// Agent 适配器注册表与路由分发（纯 Skill 模式：严格跟随启动时指定的 Agent 与模型）
import { BASE_HOME, loadConfig, getAgentConfig, resolveDataDir } from '../config.mjs';
import * as claude from './claude.mjs';
import * as agy from './agy.mjs';
import * as codex from './codex.mjs';
import * as gemini from './gemini.mjs';
import * as opencode from './opencode.mjs';
import * as workbuddy from './workbuddy.mjs';
import * as dsh from './dsh.mjs';

const ADAPTERS = [claude, agy, codex, gemini, opencode, workbuddy, dsh];
const BY_ID = new Map();
for (const a of ADAPTERS) {
  BY_ID.set(a.id, a);
  if (Array.isArray(a.aliases)) {
    for (const alias of a.aliases) BY_ID.set(alias, a);
  }
}

export function listAdapters({ root = BASE_HOME, env = process.env } = {}) {
  const config = loadConfig({ root, env });
  return ADAPTERS.map((a) => ({
    id: a.id,
    label: a.label,
    available: a.isAvailable(getAgentConfig(config, a.id), env),
  }));
}

export function resolveRuntime({ env = process.env, overrides = {} } = {}) {
  // 1. 先确定 Agent ID（--agent > 环境变量 > 自动检测本机已安装 CLI；支持别名如 codebuddy -> workbuddy）
  const requested = String(overrides.agent || env.VIBE_LEARNING_AGENT || env.VIBE_LEARNING_BACKEND || '').trim().toLowerCase();
  let adapter = null;
  if (requested) {
    adapter = BY_ID.get(requested);
    if (!adapter) {
      throw new Error(`不支持的 Agent 适配器「${requested}」，可选：${ADAPTERS.map((a) => a.id).join(', ')}`);
    }
  } else {
    adapter = ADAPTERS.find((a) => a.isAvailable({}, env)) || ADAPTERS[0];
  }

  // 2. 按 Agent 确定隔离的数据目录（显式 --home / 环境变量优先）
  const root = resolveDataDir(adapter.id, { explicitHome: overrides.home || '', env });

  // 3. 再从该 Agent 专属数据目录读取配置（如 readAnywhere / bin / 覆盖模型）
  const config = loadConfig({ root, env, overrides: { ...overrides, agent: adapter.id } });
  const agentCfg = getAgentConfig(config, adapter.id);

  return {
    adapter,
    root,
    config,
    agentCfg,
    info: {
      id: adapter.id,
      label: adapter.label,
      available: adapter.isAvailable(agentCfg, env),
      model: agentCfg.model || '',
      effort: agentCfg.effort || '',
      root,
    },
  };
}

export function startAgent({ prompt, cwd, tools, runtime, onDelta = () => {}, onStatus = () => {} }) {
  if (!runtime?.adapter) {
    return {
      done: Promise.resolve({ error: 'no_cli', message: '未指定有效的 Agent 适配器', text: '' }),
      kill: () => {},
    };
  }
  return runtime.adapter.start({
    prompt,
    cwd,
    tools,
    agentCfg: runtime.agentCfg,
    onDelta,
    onStatus,
  });
}
