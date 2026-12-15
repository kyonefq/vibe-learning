// Google Gemini CLI 适配器（gemini --output-format stream-json，通过 stdin 传长提示词）
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { findCli } from '../config.mjs';
import { wrapPromptWithScope, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

export const id = 'gemini';
export const label = 'Gemini CLI';

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!findCli('gemini', env, agentCfg.bin);
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = { ...process.env };
  const bin = findCli('gemini', env, agentCfg.bin) || 'gemini';
  const approvalMode = tools === 'learn' ? 'auto_edit' : 'plan';
  const fullPrompt = wrapPromptWithScope(prompt, {
    agentLabel: label,
    tools,
    readAnywhere: agentCfg.readAnywhere,
  });

  const args = [
    '--output-format', 'stream-json',
    '--approval-mode', approvalMode,
    ...(agentCfg.model ? ['--model', agentCfg.model] : []),
    '-p', '请严格按标准输入中的指令与格式要求作答。',
  ];

  const child = spawn(bin, args, spawnOptions(bin, cwd, env));
  let text = '';
  let stderr = '';
  let lastError = '';
  let settle;
  const done = new Promise((r) => { settle = r; });
  let over = false;
  const modelLabel = agentCfg.model || 'gemini-default';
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

    if (o.type === 'message' && o.role === 'assistant' && typeof o.content === 'string' && o.content) {
      if (o.delta) {
        text += o.content;
        if (!over) onDelta(o.content);
      } else if (!text) {
        text = o.content;
        if (!over) onDelta(o.content);
      }
    } else if (o.type === 'tool_use') {
      text = '';
      if (!over) onStatus(toolStatus(o.tool_name || o.name, o.parameters || o.input));
    } else if (o.type === 'error') {
      lastError = String(o.message || o.error || 'Gemini CLI error');
    } else if (o.type === 'result') {
      if (o.status === 'error' || o.error) {
        const msg = String(o.error?.message || o.error || lastError || 'Gemini CLI failed');
        finish({ error: errorCode(msg), message: msg.slice(0, 400), text });
      } else {
        const finalText = typeof o.response === 'string' && o.response ? o.response : text;
        finish({ text: finalText, model: modelLabel, agent: id });
      }
    }
  });

  child.on('close', () => {
    if (over) return;
    if (stderr.trim()) console.error(new Date().toISOString(), 'gemini：', stderr.trim().slice(-800));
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
