// Vibe Learning 配置管理：CLI 参数解析、按 Agent 隔离数据目录与跨平台 CLI 查找
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BASE_HOME = path.join(os.homedir(), '.vibe-learning');
export const DEFAULT_PORT = 4178;

export function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

// 解析命令行参数：node serve.mjs [run|stop|<slug>] [--agent agy] [--model xxx] [--effort high] [--home dir] [--port 4178]
export function parseCliArgs(argv = process.argv.slice(2)) {
  const out = { cmd: '', agent: '', model: '', effort: '', home: '', port: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => (i + 1 < argv.length ? argv[++i] : '');
    if (a === '--agent') out.agent = next().trim().toLowerCase();
    else if (a.startsWith('--agent=')) out.agent = a.slice(8).trim().toLowerCase();
    else if (a === '--model') out.model = next().trim();
    else if (a.startsWith('--model=')) out.model = a.slice(8).trim();
    else if (a === '--effort') out.effort = next().trim().toLowerCase();
    else if (a.startsWith('--effort=')) out.effort = a.slice(9).trim().toLowerCase();
    else if (a === '--home') out.home = next().trim();
    else if (a.startsWith('--home=')) out.home = a.slice(7).trim();
    else if (a === '--port') out.port = Number(next()) || 0;
    else if (a.startsWith('--port=')) out.port = Number(a.slice(7)) || 0;
    else if (!a.startsWith('-') && !out.cmd) out.cmd = a;
  }
  return out;
}

// 按 Agent 隔离默认数据目录（显式传了 --home 或环境变量时优先使用显式目录）
export function resolveDataDir(agentId, { explicitHome = '', env = process.env } = {}) {
  const custom = explicitHome || env.VIBE_LEARNING_HOME || env.VISUAL_LEARNING_HOME || '';
  if (custom) return path.resolve(custom);
  const safeAgent = String(agentId || 'default').replace(/[^a-z0-9_-]/gi, '') || 'default';
  return path.join(BASE_HOME, safeAgent);
}

export function resolvePort({ explicitPort = 0, env = process.env } = {}) {
  return Number(explicitPort || env.VIBE_LEARNING_PORT || env.VISUAL_LEARNING_PORT) || DEFAULT_PORT;
}

// 合并 config.json、旧版 settings.json、环境变量与启动参数（优先级：启动参数 > 环境变量 > 配置文件）
export function loadConfig({ root = BASE_HOME, env = process.env, overrides = {} } = {}) {
  const legacy = readJsonSafe(path.join(root, 'settings.json')) || {};
  const cfg = readJsonSafe(path.join(root, 'config.json')) || {};
  const merged = { ...legacy, ...cfg };

  const agent = String(
    overrides.agent
    || env.VIBE_LEARNING_AGENT
    || env.VIBE_LEARNING_BACKEND
    || merged.agent
    || '',
  ).trim().toLowerCase();

  const model = String(
    overrides.model
    || env.VIBE_LEARNING_MODEL
    || merged.model
    || '',
  ).trim();

  const effort = String(
    overrides.effort
    || env.VIBE_LEARNING_EFFORT
    || merged.effort
    || '',
  ).trim().toLowerCase();

  const readAnywhere = merged.readAnywhere === true;

  return {
    agent,
    model,
    effort,
    readAnywhere,
    agents: merged.agents && typeof merged.agents === 'object' ? merged.agents : {},
  };
}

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
