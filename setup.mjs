#!/usr/bin/env node
// 跨平台 Skill 挂载与环境自检（macOS / Windows / Linux 通用）
// 本项目作为 Agent Skill 使用，不再创建独立桌面图标；由各个 Agent 对话内唤醒并跟随其当前模型。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listAdapters } from './adapters/index.mjs';
import { mountAgentSkills } from './platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const adapters = listAdapters();
const available = adapters.filter((a) => a.available);

if (available.length) {
  console.log(`检测到可用 Agent CLI：${available.map((a) => `${a.label} (${a.id})`).join('、')}`);
} else {
  console.log('提示：暂未检测到已安装的 Agent CLI（支持 claude / agy / codex / gemini / opencode / workbuddy(codebuddy) / dsh）。');
}

const { mounted, skipped } = mountAgentSkills({ here: HERE });
for (const m of mounted) {
  console.log(`已挂载 Skill [${m.agent}]：${m.path}`);
}
for (const s of skipped) {
  console.log(`已跳过 [${s.agent}]：${s.path}（${s.reason}）`);
}

console.log(`
✓ Vibe Learning Skill 已就绪。

怎么使用
  · 直接在你正在使用的 Agent（Claude Code / Antigravity / Codex / Gemini CLI / OpenCode / WorkBuddy / DSH）里说：
    「打开 Vibe Learning」或「用 vibe-learning 学 XXX」
  · 页面会自动跟随唤醒它的 Agent 与当前模型；不同 Agent 的学习记录默认隔离在 ~/.vibe-learning/<agent>/ 下。

手动命令行（调试用）
  · 启动：node "${path.join(HERE, 'serve.mjs')}" --agent <claude|agy|codex|gemini|opencode|workbuddy|dsh> [--model <真实模型ID>]
  · 停止：node "${path.join(HERE, 'serve.mjs')}" stop
`);
