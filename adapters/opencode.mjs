// OpenCode CLI 适配器（opencode run --format json，支持 DeepSeek / OpenAI API / Ollama 等带完整工具调用）
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { findCli } from '../config.mjs';
import { wrapPromptWithScope, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

export const id = 'opencode';
export const label = 'OpenCode';

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!findCli('opencode', env, agentCfg.bin);
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = { ...process.env };
  const bin = findCli('opencode', env, agentCfg.bin) || 'opencode';
  const fullPrompt = wrapPromptWithScope(prompt, {
    agentLabel: label,
    tools,
    readAnywhere: agentCfg.readAnywhere,
  });

  const args = [
    'run',
    '--format', 'json',
    ...(agentCfg.model ? ['--model', agentCfg.model] : []),
  ];

  const child = spawn(bin, args, spawnOptions(bin, cwd, env));
  let text = '';
  let stderr = '';
  let lastError = '';
  let settle;
  const done = new Promise((r) => { settle = r; });
  let over = false;
  const modelLabel = agentCfg.model || 'opencode-default';
  const finish = (o) => { if (!over) { over = true; settle(o); } };

  child.on('error', (e) => finish({
    error: e.code === 'ENOENT' ? 'no_cli' : errorCode(e.message),
    message: e.message,
    text,
  }));
  child.stdin.on('error', () => {});
  child.stdin.end(fullPrompt, 'utf8');
  child.stderr.on('data', (b) => { stderr = (stderr + b).slice(-4000); });

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let o;
    try { o = JSON.parse(line); } catch { return; }

    if (o.type === 'text') {
      const chunk = typeof o.part?.text === 'string' ? o.part.text : (typeof o.text === 'string' ? o.text : '');
      if (chunk) {
        text += chunk;
        if (!over) onDelta(chunk);
      }
    } else if (o.type === 'tool_use') {
      text = '';
      const toolName = o.part?.tool || o.tool || '';
      const input = o.part?.state?.input || o.input || {};
      if (!over) onStatus(toolStatus(toolName, input));
    } else if (o.type === 'error') {
      lastError = String(o.error?.message || o.message || 'OpenCode error');
    }
  });

  child.on('close', () => {
    if (over) return;
    if (stderr.trim()) console.error(new Date().toISOString(), 'opencode：', stderr.trim().slice(-800));
    if (text) {
      finish({ text, model: modelLabel, agent: id });
    } else {
      const detail = lastError || stderr.trim();
      finish({ error: errorCode(detail), message: detail.slice(-400), text });
    }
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
