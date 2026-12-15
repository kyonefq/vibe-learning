// Vibe Learning 配置管理：数据目录、用户配置（config.json）、旧版 settings.json 兼容与 CLI 路径发现
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = process.env.VIBE_LEARNING_HOME
  || process.env.VISUAL_LEARNING_HOME
  || path.join(os.homedir(), '.vibe-learning');

export const PORT = Number(process.env.VIBE_LEARNING_PORT || process.env.VISUAL_LEARNING_PORT) || 4178;

export function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

// 合并 config.json 与旧版 settings.json（保持向后兼容）
export function loadConfig(root = ROOT, env = process.env) {
  const legacy = readJsonSafe(path.join(root, 'settings.json')) || {};
  const cfg = readJsonSafe(path.join(root, 'config.json')) || {};
  const merged = { ...legacy, ...cfg };

  const agent = String(env.VIBE_LEARNING_AGENT || env.VIBE_LEARNING_BACKEND || merged.agent || '').trim().toLowerCase();
  const model = String(env.VIBE_LEARNING_MODEL || merged.model || '').trim();
  const effort = String(env.VIBE_LEARNING_EFFORT || merged.effort || '').trim().toLowerCase();
  const readAnywhere = merged.readAnywhere === true;

  return {
    agent,
    model,
    effort,
    readAnywhere,
    agents: merged.agents && typeof merged.agents === 'object' ? merged.agents : {},
  };
}

// 将用户在页面上选择的 agent / model / effort 持久化到 ~/.vibe-learning/config.json
export function saveConfig(patch, root = ROOT) {
  const file = path.join(root, 'config.json');
  const prev = readJsonSafe(file) || {};
  const next = { ...prev };
  if (typeof patch.agent === 'string') next.agent = patch.agent.trim().toLowerCase();
  if (typeof patch.model === 'string') {
    const m = patch.model.trim();
    if (m) next.model = m;
    else delete next.model;
  }
  if (typeof patch.effort === 'string') {
    const e = patch.effort.trim().toLowerCase();
    if (e) next.effort = e;
    else delete next.effort;
  }
  fs.mkdirSync(root, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
  return next;
}

// 获取特定适配器的独立配置项（如 model / effort / bin）
export function getAgentConfig(config, agentId) {
  const perAgent = config?.agents?.[agentId];
  const base = perAgent && typeof perAgent === 'object' ? perAgent : {};
  return {
    bin: typeof base.bin === 'string' ? base.bin.trim() : '',
    model: config?.model || (typeof base.model === 'string' ? base.model.trim() : ''),
    effort: config?.effort || (typeof base.effort === 'string' ? base.effort.trim().toLowerCase() : ''),
    readAnywhere: config?.readAnywhere === true,
  };
}

// topic.json 的 sources 里写的、确实存在的文件夹（是文件就取所在目录）
export function sourceDirs(cwd) {
  const topic = readJsonSafe(path.join(cwd, 'topic.json'));
  const out = new Set();
  for (const s of Array.isArray(topic?.sources) ? topic.sources : []) {
    const raw = typeof s?.path === 'string' ? s.path : '';
    const p = raw.replace(/^~(?=[\\/]|$)/, os.homedir());
    if (!p || !path.isAbsolute(p)) continue;
    try {
      out.add(fs.statSync(p).isDirectory() ? p : path.dirname(p));
    } catch { /* 路径不存在时跳过 */ }
  }
  return [...out].slice(0, 8);
}

export function cleanEnv(baseEnv, stripKeys) {
  const env = { ...baseEnv };
  for (const k of stripKeys) delete env[k];
  return env;
}

function extraBinDirs() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(appData, 'npm'),
      path.join(localAppData, 'Programs'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.claude', 'local'),
    ];
  }
  return [
    path.join(home, '.local', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.gemini', 'antigravity', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
}

// 跨平台查找 CLI 可执行文件（Windows 下同时检查 .cmd / .exe / .bat）
export function findCli(name, env = process.env, explicitBin = '') {
  if (explicitBin) {
    try {
      if (fs.statSync(explicitBin).isFile()) return explicitBin;
    } catch { /* 继续按 PATH 找 */ }
  }
  const pathKey = process.platform === 'win32'
    ? Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH'
    : 'PATH';
  const pathDirs = String(env[pathKey] || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (path.extname(name) ? [''] : ['.cmd', '.exe', '.bat', ''])
    : [''];
  const seen = new Set();

  for (const dir of [...pathDirs, ...extraBinDirs()]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const ext of exts) {
      const full = path.join(dir, name + ext);
      try {
        const st = fs.statSync(full);
        if (!st.isFile()) continue;
        if (process.platform !== 'win32') fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch { /* 不在这里 */ }
    }
  }
  return '';
}
