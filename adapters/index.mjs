// Agent 适配器注册表与路由分发
import { ROOT, loadConfig, getAgentConfig } from '../config.mjs';
import * as claude from './claude.mjs';
import * as agy from './agy.mjs';
import * as codex from './codex.mjs';
import * as gemini from './gemini.mjs';
import * as opencode from './opencode.mjs';

// 优先级顺序：未显式指定时，优先 claude 保持原版兼容，其次自动选择本机已安装的 CLI
const ADAPTERS = [claude, agy, codex, gemini, opencode];
const BY_ID = new Map(ADAPTERS.map((a) => [a.id, a]));

export function listAdapters(root = ROOT, env = process.env) {
  const config = loadConfig(root, env);
  return ADAPTERS.map((a) => ({
    id: a.id,
    label: a.label,
    available: a.isAvailable(getAgentConfig(config, a.id), env),
  }));
}

export function resolveAdapter(root = ROOT, env = process.env) {
  const config = loadConfig(root, env);
  if (config.agent) {
    const picked = BY_ID.get(config.agent);
    if (!picked) {
      throw new Error(`不支持的 Agent 适配器「${config.agent}」，可选：${ADAPTERS.map((a) => a.id).join(', ')}`);
    }
    return { adapter: picked, config, agentCfg: getAgentConfig(config, picked.id) };
  }
  for (const a of ADAPTERS) {
    const agentCfg = getAgentConfig(config, a.id);
    if (a.isAvailable(agentCfg, env)) return { adapter: a, config, agentCfg };
  }
  const fallback = ADAPTERS[0];
  return { adapter: fallback, config, agentCfg: getAgentConfig(config, fallback.id) };
}

export function getActiveAdapterInfo(root = ROOT, env = process.env) {
  try {
    const { adapter, agentCfg } = resolveAdapter(root, env);
    return {
      id: adapter.id,
      label: adapter.label,
      available: adapter.isAvailable(agentCfg, env),
      model: agentCfg.model || '',
      effort: agentCfg.effort || '',
    };
  } catch (e) {
    return { id: 'unknown', label: 'Unknown', available: false, error: e.message };
  }
}

export function startAgent({ prompt, cwd, tools, root = ROOT, env = process.env, onDelta = () => {}, onStatus = () => {} }) {
  let resolved;
  try {
    resolved = resolveAdapter(root, env);
  } catch (e) {
    return {
      done: Promise.resolve({ error: 'no_cli', message: e.message, text: '' }),
      kill: () => {},
    };
  }
  const { adapter, agentCfg } = resolved;
  return adapter.start({ prompt, cwd, tools, agentCfg, onDelta, onStatus });
}
