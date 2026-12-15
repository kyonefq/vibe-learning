// Antigravity CLI (agy) 适配器（流式 NDJSON 输入输出 + 工具沙箱权限隔离）
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { cleanEnv, findCli, sourceDirs } from '../config.mjs';
import { SYSTEM_PROMPT, narrowScopeNote, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

const SESSION_ENV = [
  'ANTIGRAVITY_AGENT', 'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_LS_ADDRESS', 'ANTIGRAVITY_LS_VERSION', 'ANTIGRAVITY_PROJECT_ID',
  'ANTIGRAVITY_TRAJECTORY_ID', 'ANTIGRAVITY_SOURCE_METADATA',
  'ANTIGRAVITY_PLUGIN_SHIM_DIR', 'AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP',
];

export const id = 'agy';
export const label = 'Antigravity';

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!findCli('agy', env, agentCfg.bin);
}

// 按任务档位构造 --settings 权限（禁止执行终端命令和 MCP；只允许在 files/ 下写文件）
function buildPermissions(cwd, tools, dirs, wide) {
  const deny = ['command(*)', 'mcp(*)', 'execute_url(*)', 'download_url(*)'];
  const allow = [];

  if (tools === 'learn') {
    deny.push(
      `write_file(${path.join(cwd, 'topic.json')})`,
      `write_file(${path.join(cwd, 'data')})`,
      `write_file(${path.join(cwd, 'media')})`,
      `write_file(${path.join(cwd, 'source')})`,
      ...dirs.map((d) => `write_file(${d})`),
    );
    allow.push(
      'read_url(*)',
      `read_file(${cwd})`,
      `write_file(${path.join(cwd, 'files')})`,
      ...dirs.map((d) => `read_file(${d})`),
    );
    if (wide) allow.push('read_file(*)');
  } else if (tools === 'research') {
    deny.push('write_file(*)');
    allow.push('read_url(*)', `read_file(${cwd})`, ...dirs.map((d) => `read_file(${d})`));
    if (wide) allow.push('read_file(*)');
  } else {
    deny.push('write_file(*)', 'read_file(*)', 'read_url(*)');
  }

  return { toolPermission: 'request-review', permissions: { deny, allow } };
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = cleanEnv(process.env, SESSION_ENV);
  const bin = findCli('agy', env, agentCfg.bin) || 'agy';
  const hasTools = tools === 'learn' || tools === 'research';
  const wide = Boolean(hasTools && agentCfg.readAnywhere);
  const dirs = hasTools ? sourceDirs(cwd) : [];
  const perms = buildPermissions(cwd, tools, dirs, wide);

  const scopeNote = !hasTools
    ? '\n\n本次不要调用任何工具，直接按要求输出。'
    : (!wide ? narrowScopeNote(label) : '') + (tools === 'learn'
      ? '\n\n只能往当前目录的 files/ 里保存文件，不要修改 topic.json 或 data/，不要执行终端命令。'
      : '\n\n本次只需调研并输出 JSON，不要修改或创建任何文件，不要执行终端命令。');

  const fullPrompt = SYSTEM_PROMPT + scopeNote + '\n\n' + prompt;
  const args = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--disable-slash-commands',
    '--sandbox',
    '--settings', JSON.stringify(perms),
    ...(agentCfg.model ? ['--model', agentCfg.model] : []),
    ...(agentCfg.effort ? ['--effort', agentCfg.effort] : []),
    ...dirs.flatMap((d) => ['--add-dir', d]),
  ];

  const child = spawn(bin, args, spawnOptions(bin, cwd, env));
  let text = '';
  let stderr = '';
  const seenTools = new Set();
  let settle;
  const done = new Promise((r) => { settle = r; });
  let over = false;
  const modelLabel = agentCfg.model || 'agy-default';
  const finish = (o) => { if (!over) { over = true; settle(o); } };

  child.on('error', (e) => finish({
    error: e.code === 'ENOENT' ? 'no_cli' : 'upstream_error',
    message: e.message,
    text,
  }));
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ event: 'user', message: { content: fullPrompt } }) + '\n');
  child.stderr.on('data', (b) => { stderr = (stderr + b).slice(-4000); });

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let o;
    try { o = JSON.parse(line); } catch { return; }
    if (o.event === 'step_update') {
      const u = o.step_update;
      if (!u) return;
      if (u.step_type === 'agent_response' && typeof u.text_delta === 'string' && u.text_delta) {
        text += u.text_delta;
        if (!over) onDelta(u.text_delta);
      } else if (u.step_type === 'tool' && !seenTools.has(u.step_index)) {
        seenTools.add(u.step_index);
        text = '';
        if (!over) onStatus(toolStatus(u.tool_name || u.tool_info?.name, u.tool_info?.parameters));
      }
    } else if (o.event === 'result') {
      const r = o.result ?? {};
      if (r.status !== 'SUCCESS') {
        finish({ error: errorCode(r.error || r.status), message: String(r.error || r.status || '').slice(0, 400), text });
      } else {
        finish({ text: typeof r.response === 'string' && r.response ? r.response : text, model: modelLabel, agent: id });
      }
    }
  });

  child.on('close', () => {
    if (over) return;
    if (stderr.trim()) console.error(new Date().toISOString(), 'agy：', stderr.trim().slice(-800));
    finish(text ? { text, model: modelLabel, agent: id } : { error: errorCode(stderr), message: stderr.trim().slice(-400), text });
  });

  return {
    done,
    kill: () => {
      if (!over) {
        finish({ error: 'cancelled', text });
        killProcessTree(child);
      }
    },
  };
}
