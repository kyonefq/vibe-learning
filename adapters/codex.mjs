// OpenAI Codex CLI 适配器（codex exec --json，通过 stdin 传提示词，兼容 Win/Mac/Linux）
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { findCli } from '../config.mjs';
import { wrapPromptWithScope, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

export const id = 'codex';
export const label = 'Codex CLI';

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!findCli('codex', env, agentCfg.bin);
}

function codexItemStatus(item) {
  const type = String(item?.type ?? '');
  if (type === 'web_search') return '在网上搜资料';
  if (type === 'mcp_tool_call') return toolStatus(item.tool || item.name, item.arguments);
  if (type === 'file_change') return '在保存文件';
  if (type === 'command_execution') return '在查资料';
  return '';
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = { ...process.env };
  const bin = findCli('codex', env, agentCfg.bin) || 'codex';
  const sandbox = tools === 'learn' ? 'workspace-write' : 'read-only';
  const fullPrompt = wrapPromptWithScope(prompt, {
    agentLabel: label,
    tools,
    readAnywhere: agentCfg.readAnywhere,
  });

  const args = [
    'exec',
    '--skip-git-repo-check',
    '--sandbox', sandbox,
    '-C', cwd,
    '--json',
    ...(agentCfg.model ? ['--model', agentCfg.model] : []),
    ...(agentCfg.effort ? ['-c', `model_reasoning_effort="${agentCfg.effort}"`] : []),
    ...(tools === 'none' ? ['-c', 'web_search="disabled"'] : ['-c', 'web_search="cached"']),
    '-',
  ];

  const child = spawn(bin, args, spawnOptions(bin, cwd, env));
  let text = '';
  let emittedText = '';
  let stderr = '';
  let pendingError = '';
  let settle;
  const done = new Promise((r) => { settle = r; });
  let over = false;
  const modelLabel = agentCfg.model || 'codex-default';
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

    if (o.type === 'item.started' || o.type === 'item/started') {
      const s = codexItemStatus(o.item);
      if (s && !over) onStatus(s);
    } else if (o.type === 'item.completed' || o.type === 'item/completed') {
      const item = o.item ?? {};
      if (item.type === 'agent_message' && typeof item.text === 'string' && item.text) {
        text = item.text;
      } else {
        const s = codexItemStatus(item);
        if (s && !over) onStatus(s);
      }
    } else if (o.type === 'turn.completed' || o.type === 'turn/completed') {
      const turn = o.turn ?? {};
      if (turn.status === 'failed') {
        const msg = turn.error?.message || pendingError || 'Codex turn failed';
        finish({ error: errorCode(msg), message: String(msg).slice(0, 400), text });
      } else if (turn.status === 'interrupted') {
        finish({ error: 'cancelled', text });
      } else if (text) {
        if (text !== emittedText && !over) {
          emittedText = text;
          onDelta(text);
        }
        finish({ text, model: modelLabel, agent: id });
      } else {
        const msg = pendingError || 'Codex 未返回有效内容';
        finish({ error: errorCode(msg), message: String(msg).slice(0, 400), text });
      }
    } else if (o.type === 'turn.failed') {
      const msg = o.error?.message || 'Codex turn failed';
      finish({ error: errorCode(msg), message: String(msg).slice(0, 400), text });
    } else if (o.type === 'error') {
      pendingError = String(o.error?.message || o.message || o.detail || 'Codex request failed');
    }
  });

  child.on('close', () => {
    if (over) return;
    if (stderr.trim()) console.error(new Date().toISOString(), 'codex exec：', stderr.trim().slice(-800));
    if (text) {
      if (text !== emittedText) onDelta(text);
      finish({ text, model: modelLabel, agent: id });
    } else {
      const detail = pendingError || stderr.trim();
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
