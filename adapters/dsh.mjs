// DeepSeek Harness (DSH) CLI 适配器（dsh --profile <headless-profile> --json）
// 1. 自动扫描 $DSH_HOME/profiles/*，优先选用已包含 @deepseek-ai/dsh-headless 且支持目标 provider 的 profile；
// 2. 通过官方 --patch 临时叠加层恢复 headless 默认关闭的凭证服务，并同步 web/tui 已配好的 llm-pi-ai 与默认模型；
// 3. 若遇到第三方渠道插件未装进无头 profile（NO_ADAPTER），自动反查插件包名并给出精准补装命令。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { cleanEnv, findCli, readJsonSafe } from '../config.mjs';
import { wrapPromptWithScope, toolStatus, errorCode, killProcessTree, spawnOptions } from './common.mjs';

const SESSION_ENV = ['DSH_SESSION_ID'];
const SYNCED_PATCH_IDS = new Set(['llm-pi-ai', 'llm-deepseek']);

export const id = 'dsh';
export const label = 'DeepSeek Harness (DSH)';

export function isAvailable(agentCfg = {}, env = process.env) {
  return !!findCli('dsh', env, agentCfg.bin);
}

function getDshHome(env) {
  return env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

// 解析 cordis.patch.yml 中的顶层插件段落：[{ id, name, text }]
function parsePatchBlocks(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^-\s+id:\s*['"]?([A-Za-z0-9_.-]+)['"]?\s*$/.exec(lines[i]);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && !/^-\s+/.test(lines[j])) j++;
    const text = lines.slice(i, j).join('\n').trimEnd();
    const nm = /^\s+name:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(text);
    blocks.push({ id: m[1], name: nm ? nm[1].trim() : '', text });
    i = j - 1;
  }
  return blocks;
}

// 读取 web/tui profile 中已配好的默认 provider（当未显式传 --model 时用于匹配无头 profile）
function detectDefaultProvider(dshHome) {
  for (const prof of ['web', 'tui']) {
    const file = path.join(dshHome, 'profiles', prof, 'cordis.patch.yml');
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const def = parsePatchBlocks(raw).find((b) => b.id === 'agent-default-model');
    if (!def) continue;
    const pm = /^\s+provider:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(def.text);
    if (pm) return pm[1].trim();
  }
  return '';
}

// 从 web/tui 的 cordis.patch.yml 反查某个自定义 provider 归属的插件包名（便于缺失时提示补装）
export function findProviderPluginPackage(provider, dshHome) {
  if (!provider) return '';
  const needle = new RegExp(`(^|\\s|['"])${provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(['"]|:|\\s|$)`);
  for (const prof of ['web', 'tui']) {
    const file = path.join(dshHome, 'profiles', prof, 'cordis.patch.yml');
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const b of parsePatchBlocks(raw)) {
      if (b.id === 'agent-default-model' || SYNCED_PATCH_IDS.has(b.id)) continue;
      if (b.name && !b.name.startsWith('@deepseek-ai/dsh-client-') && needle.test(b.text)) {
        return b.name;
      }
    }
  }
  return '';
}

// 判断一个 profile 是否为无头 profile（bundles 中包含 @deepseek-ai/dsh-headless）
function isHeadlessProfile(profDir) {
  const pkg = readJsonSafe(path.join(profDir, 'package.json'));
  const bundles = pkg?.dsh?.profile?.bundles;
  return Array.isArray(bundles) && bundles.includes('@deepseek-ai/dsh-headless');
}

// 判断无头 profile 是否已经支持目标 provider（匹配其包名、依赖或 patch 配置）
function profileSupportsProvider(profDir, provider, pluginPkg) {
  if (!provider) return false;
  const pkg = readJsonSafe(path.join(profDir, 'package.json')) || {};
  const bundles = Array.isArray(pkg?.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];
  const deps = pkg.dependencies && typeof pkg.dependencies === 'object' ? Object.keys(pkg.dependencies) : [];
  if (pluginPkg && (bundles.includes(pluginPkg) || deps.includes(pluginPkg))) return true;

  let patchRaw = '';
  try { patchRaw = fs.readFileSync(path.join(profDir, 'cordis.patch.yml'), 'utf8'); } catch { /* 可选 */ }
  const escaped = provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(^|\\s|['"])${escaped}(['"]|:|\\s|$)`, 'm').test(patchRaw)) return true;

  const token = provider.split(/[-_]/)[0];
  if (token && token.length >= 3 && [...bundles, ...deps].some((p) => p.toLowerCase().includes(token.toLowerCase()))) {
    return true;
  }
  return false;
}

// 自动挑选最合适的无头 profile（显式指定 > 匹配目标 provider 的无头 profile > headless）
export function pickHeadlessProfile({ model = '', explicitProfile = '', env = process.env } = {}) {
  if (explicitProfile) return explicitProfile;
  if (env.VIBE_LEARNING_DSH_PROFILE) return String(env.VIBE_LEARNING_DSH_PROFILE).trim();

  const dshHome = getDshHome(env);
  const profilesDir = path.join(dshHome, 'profiles');
  let entries = [];
  try { entries = fs.readdirSync(profilesDir, { withFileTypes: true }); } catch { return 'headless'; }

  const slash = String(model || '').indexOf('/');
  const targetProvider = slash > 0 ? String(model).slice(0, slash).trim() : detectDefaultProvider(dshHome);
  const pluginPkg = findProviderPluginPackage(targetProvider, dshHome);

  const headlessProfiles = entries
    .filter((e) => e.isDirectory() && isHeadlessProfile(path.join(profilesDir, e.name)))
    .map((e) => e.name)
    .sort((a, b) => (a === 'headless' ? -1 : b === 'headless' ? 1 : a.localeCompare(b)));

  if (targetProvider) {
    const matched = headlessProfiles.find((name) =>
      profileSupportsProvider(path.join(profilesDir, name), targetProvider, pluginPkg),
    );
    if (matched) return matched;
  }

  return headlessProfiles.includes('headless') ? 'headless' : (headlessProfiles[0] || 'headless');
}

// 从用户的 web/tui profile 中提取纯模型/供应商配置段（不拉入 UI/WebServer 等非 headless 插件）
function extractWebLlmPatches(env, includeDefaultModel) {
  const dshHome = getDshHome(env);
  const wanted = new Set(SYNCED_PATCH_IDS);
  if (includeDefaultModel) wanted.add('agent-default-model');

  for (const prof of ['web', 'tui']) {
    const file = path.join(dshHome, 'profiles', prof, 'cordis.patch.yml');
    let raw = '';
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const chunks = parsePatchBlocks(raw).filter((b) => wanted.has(b.id)).map((b) => b.text);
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

function formatFinalError(reason, stderr, env) {
  let msg = '';
  if (reason && typeof reason === 'object') {
    msg = reason.error?.message || reason.message || reason.error?.code || reason.kind || '';
  } else if (typeof reason === 'string') {
    msg = reason;
  }
  msg = String(msg || stderr.trim() || 'DSH ended without answer');

  // 若是第三方渠道插件未安装到 headless profile，自动补充可执行的安装提示
  const m = /no adapter registered for provider "([^"]+)"/i.exec(msg);
  if (m) {
    const pkg = findProviderPluginPackage(m[1], getDshHome(env));
    if (pkg) msg += `（请在终端执行：dsh plugin --profile headless add ${pkg}）`;
  }
  return msg;
}

export function start({ prompt, cwd, tools, agentCfg = {}, onDelta = () => {}, onStatus = () => {} }) {
  const env = cleanEnv(process.env, SESSION_ENV);
  env.DSH_PERMISSION_MODE = tools === 'learn' ? 'workspace-write' : 'read-only';

  const bin = findCli('dsh', env, agentCfg.bin) || 'dsh';
  const model = agentCfg.model || '';
  const profile = pickHeadlessProfile({ model, explicitProfile: agentCfg.profile || '', env });
  const patchPath = createRuntimePatch(model, env);
  const cleanupPatch = () => {
    try { fs.unlinkSync(patchPath); } catch { /* 已清理 */ }
  };

  const fullPrompt = wrapPromptWithScope(prompt, {
    agentLabel: label,
    tools,
    readAnywhere: agentCfg.readAnywhere,
  });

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
        const msg = formatFinalError(o.reason, stderr, env);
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
    if (stderr.trim()) console.error(new Date().toISOString(), `dsh (${profile})：`, stderr.trim().slice(-800));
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
