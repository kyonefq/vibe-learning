// Claude Code CLI 适配器（从原版 serve.mjs 拆出，兼容原版行为并修复 --safe-mode 废弃问题）
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { cleanEnv, findCli, sourceDirs } from '../config.mjs';
import { SYSTEM_PROMPT, narrowScopeNote, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

const DEFAULT_MODEL = 'opus';
const DEFAULT_EFFORT = 'high';

// 每种是 [能用的工具, 不用问就允许的]；没列进第二项的，--permission-mode dontAsk 下一律拒绝
const CLAUDE_TOOLS = {
  learn: ['Read,Grep,Glob,WebSearch,WebFetch,Write,Edit', 'WebSearch,WebFetch,Edit(./files/**)'],
  research: ['Read,Grep,Glob,WebSearch,WebFetch', 'WebSearch,WebFetch'],
};
const READ_ANYWHERE = 'Read,Grep,Glob';

// 清除嵌套会话环境变量（保留 CLAUDE_EFFORT 以便继承，参考社区 PR #14）
const SESSION_ENV = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH', 'CLAUDE_PID',
];

export const id = 'claude';
export const label = 'Claude Code';

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!findCli('claude', env, agentCfg.bin);
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = cleanEnv(process.env, SESSION_ENV);
  const bin = findCli('claude', env, agentCfg.bin) || 'claude';
  const model = agentCfg.model || DEFAULT_MODEL;
  const effort = agentCfg.effort || DEFAULT_EFFORT;
  const t = CLAUDE_TOOLS[tools];
  const wide = Boolean(t && agentCfg.readAnywhere);

  const access = !t ? [] : [
    '--allowedTools', wide ? `${READ_ANYWHERE},${t[1]}` : t[1],
    ...sourceDirs(cwd).flatMap((d) => ['--add-dir', d]),
    '--permission-mode', 'dontAsk',
  ];

  const args = [
    '-p',
    '--setting-sources', '',
    '--tools', t ? t[0] : '',
    ...access,
    '--strict-mcp-config',
    '--no-session-persistence',
    '--model', model,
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
  const finish = (o) => { if (!over) { over = true; settle(o); } };

  child.on('error', (e) => finish({
    error: e.code === 'ENOENT' ? 'no_cli' : 'upstream_error',
    message: e.message,
    text,
  }));
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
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
      if (o.is_error || o.subtype !== 'success') {
        finish({ error: errorCode(o.result ?? o.subtype), message: String(o.result ?? o.subtype ?? '').slice(0, 400), text });
      } else {
        finish({ text: typeof o.result === 'string' && o.result ? o.result : text, model, agent: id });
      }
    }
  });

  child.on('close', () => {
    if (over) return;
    if (stderr.trim()) console.error(new Date().toISOString(), 'claude -p：', stderr.trim().slice(-800));
    finish(text ? { text, model, agent: id } : { error: errorCode(stderr), message: stderr.trim().slice(-400), text });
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
