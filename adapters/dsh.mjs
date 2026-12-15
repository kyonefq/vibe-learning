// DeepSeek Harness (DSH) CLI 适配器（dsh --profile headless --json）
// 通过官方 --patch 临时叠加层恢复 headless 默认关闭的凭证服务，并同步 web profile 里已配好的模型与供应商。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { cleanEnv, findCli } from '../config.mjs';
import { wrapPromptWithScope, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

const SESSION_ENV = ['DSH_SESSION_ID'];
const SYNCED_PATCH_IDS = new Set(['llm-pi-ai', 'llm-deepseek']);

export const id = 'dsh';
export const label = 'DeepSeek Harness (DSH)';

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!findCli('dsh', env, agentCfg.bin);
}

// 从用户的 web/tui profile 中提取纯模型/供应商配置段（不拉入 UI/WebServer 等非 headless 插件）
function extractWebLlmPatches(env, includeDefaultModel) {
  const dshHome = env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const wanted = new Set(SYNCED_PATCH_IDS);
  if (includeDefaultModel) wanted.add('agent-default-model');

  for (const prof of ['web', 'tui']) {
    const file = path.join(dshHome, 'profiles', prof, 'cordis.patch.yml');
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const lines = raw.split(/\r?\n/);
    const chunks = [];
    for (let i = 0; i < lines.length; i++) {
      const m = /^-\s+id:\s*['"]?([A-Za-z0-9_.-]+)['"]?\s*$/.exec(lines[i]);
      if (!m || !wanted.has(m[1])) continue;
      let j = i + 1;
      while (j < lines.length && !/^-\s+/.test(lines[j])) j++;
      chunks.push(lines.slice(i, j).join('\n').trimEnd());
      i = j - 1;
    }
    if (chunks.length) return chunks.join('\n');
  }
  return '';
}

// 构造官方 --patch 临时叠加层（0600 权限，调用结束自动删除）
function createRuntimePatch(modelSpec, env) {
  const rawModel = String(modelSpec || '').trim();
  const sections = [
    '- id: credentials\n  disabled: false',
    '- id: authorization\n  disabled: false',
    '- id: deepseek-account\n  disabled: false',
  ];

  const inherited = extractWebLlmPatches(env, !rawModel);
  if (inherited) sections.push(inherited);

  if (rawModel) {
    const slash = rawModel.indexOf('/');
    const modelLines = ['- id: agent-default-model', '  config:'];
    if (slash > 0 && slash < rawModel.length - 1) {
      modelLines.push(`    provider: ${JSON.stringify(rawModel.slice(0, slash))}`);
      modelLines.push(`    model: ${JSON.stringify(rawModel.slice(slash + 1))}`);
    } else {
      modelLines.push(`    model: ${JSON.stringify(rawModel)}`);
    }
    sections.push(modelLines.join('\n'));
  }

  const patchPath = path.join(
    os.tmpdir(),
    `vl-dsh-patch-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.yml`,
  );
  fs.writeFileSync(patchPath, sections.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
  return patchPath;
}

function formatFinalError(reason, stderr) {
  if (reason && typeof reason === 'object') {
    const msg = reason.error?.message || reason.message || reason.error?.code || reason.kind;
    if (msg) return String(msg);
  } else if (typeof reason === 'string' && reason) {
    return reason;
  }
  return stderr.trim() || 'DSH ended without answer';
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = cleanEnv(process.env, SESSION_ENV);
  env.DSH_PERMISSION_MODE = tools === 'learn' ? 'workspace-write' : 'read-only';

  const bin = findCli('dsh', env, agentCfg.bin) || 'dsh';
  const model = agentCfg.model || '';
  const patchPath = createRuntimePatch(model, env);
  const cleanupPatch = () => {
    try { fs.unlinkSync(patchPath); } catch { /* 已清理 */ }
  };

  const fullPrompt = wrapPromptWithScope(prompt, {
    agentLabel: label,
    tools,
    readAnywhere: agentCfg.readAnywhere,
  });

  const profile = String(env.VIBE_LEARNING_DSH_PROFILE || agentCfg.profile || 'headless').trim() || 'headless';
  const args = ['--profile', profile, '--patch', patchPath, '--json'];
  const child = spawn(bin, args, spawnOptions(bin, cwd, env));

  let text = '';
  let stderr = '';
  let settle;
  const done = new Promise((r) => { settle = r; });
  let over = false;
  const modelLabel = model || 'dsh-default';
  const finish = (o) => {
    cleanupPatch();
    if (!over) {
      over = true;
      settle(o);
    }
  };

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

    if (o.type === 'text' && typeof o.text === 'string' && o.text) {
      text += o.text;
      if (!over) onDelta(o.text);
    } else if (o.type === 'tool_call') {
      text = '';
      if (!over) onStatus(toolStatus(o.tool || o.name, o.input));
    } else if (o.type === 'final') {
      const finalText = typeof o.text === 'string' && o.text ? o.text : text;
      if (finalText) {
        if (!text && !over) onDelta(finalText);
        finish({ text: finalText, model: modelLabel, agent: id });
      } else {
        const msg = formatFinalError(o.reason, stderr);
        finish({ error: errorCode(msg), message: msg.slice(-400), text });
      }
    } else if (o.type === 'error') {
      const msg = String(o.message || o.error?.message || o.error || 'DSH error');
      finish({ error: errorCode(msg), message: msg.slice(0, 400), text });
    }
  });

  child.on('close', () => {
    if (over) {
      cleanupPatch();
      return;
    }
    if (stderr.trim()) console.error(new Date().toISOString(), 'dsh headless：', stderr.trim().slice(-800));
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
