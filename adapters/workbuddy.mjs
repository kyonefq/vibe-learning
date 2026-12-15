// WorkBuddy / CodeBuddy CLI 适配器（通过官方 codebuddy 无头流式协议接入，不触碰桌面端私有加密存储）
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { cleanEnv, findCli, sourceDirs } from '../config.mjs';
import { SYSTEM_PROMPT, narrowScopeNote, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

const CODEBUDDY_TOOLS = {
  learn: ['Read,Grep,Glob,WebSearch,WebFetch,Write,Edit', 'WebSearch,WebFetch,Edit(./files/**)'],
  research: ['Read,Grep,Glob,WebSearch,WebFetch', 'WebSearch,WebFetch'],
};
const READ_ANYWHERE = 'Read,Grep,Glob';

const SESSION_ENV = [
  'CODEBUDDY_SESSION_ID', 'CODEBUDDY_ENTRYPOINT', 'WORKBUDDY_SESSION_ID',
];

export const id = 'workbuddy';
export const aliases = ['codebuddy'];
export const label = 'WorkBuddy / CodeBuddy';

function resolveBin(agentCfg = {}, env = process.env) {
  return findCli('codebuddy', env, agentCfg.bin) || findCli('workbuddy', env, '');
}

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!resolveBin(agentCfg, env);
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = cleanEnv(process.env, SESSION_ENV);
  const bin = resolveBin(agentCfg, env) || 'codebuddy';
  const model = agentCfg.model || '';
  const effort = agentCfg.effort || '';
  const t = CODEBUDDY_TOOLS[tools];
  const wide = Boolean(t && agentCfg.readAnywhere);

  const access = !t ? [] : [
    '--allowedTools', wide ? `${READ_ANYWHERE},${t[1]}` : t[1],
    ...sourceDirs(cwd).flatMap((d) => ['--add-dir', d]),
    '--permission-mode', 'dontAsk',
  ];

  // codebuddy 不支持 --safe-mode，其余流式与工具白名单参数与 Claude 兼容
  const args = [
    '-p',
    '--tools', t ? t[0] : '',
    ...access,
    '--strict-mcp-config',
    '--no-session-persistence',
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    '--system-prompt', SYSTEM_PROMPT + (t && !wide ? narrowScopeNote(label) : ''),
    '--output-format', 'stream-json',
    '--include-partial-messages',
    '--verbose',
  ];

  const child = spawn(bin, args, spawnOptions(bin, cwd, env));
  let text = '';
  let stderr = '';
  let settle;
  const done = new Promise((r) => { settle = r; });
  let over = false;
  const modelLabel = model || 'workbuddy-default';
  const finish = (o) => { if (!over) { over = true; settle(o); } };

  child.on('error', (e) => finish({
    error: e.code === 'ENOENT' ? 'no_cli' : errorCode(e.message),
    message: e.message,
    text,
  }));
  child.stdin.on('error', () => {});
  child.stdin.end(prompt, 'utf8');
  child.stderr.on('data', (b) => { stderr = (stderr + b).slice(-4000); });

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let o;
    try { o = JSON.parse(line); } catch { return; }
    if (o.type === 'stream_event' && o.event?.type === 'content_block_delta' && o.event.delta?.type === 'text_delta') {
      text += o.event.delta.text;
      if (!over) onDelta(o.event.delta.text);
    } else if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
      for (const c of o.message.content) {
        if (c?.type !== 'tool_use') continue;
        text = '';
        if (!over) onStatus(toolStatus(c.name, c.input));
      }
    } else if (o.type === 'result') {
      if (o.is_error || (o.subtype && o.subtype !== 'success')) {
        finish({ error: errorCode(o.result ?? o.subtype), message: String(o.result ?? o.subtype ?? '').slice(0, 400), text });
      } else {
        finish({ text: typeof o.result === 'string' && o.result ? o.result : text, model: modelLabel, agent: id });
      }
    }
  });

  child.on('close', () => {
    if (over) return;
    if (stderr.trim()) console.error(new Date().toISOString(), 'codebuddy -p：', stderr.trim().slice(-800));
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
