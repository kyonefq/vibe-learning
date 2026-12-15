#!/usr/bin/env node
// 跨平台初始化：macOS / Windows / Linux 通用。
//   1. 检测本机已安装的 Agent CLI（claude / agy / codex / gemini / opencode）
//   2. 创建数据目录和对应平台的快捷方式 / 启动脚本
//   3. 自动拉起服务并打开浏览器首页（设 VIBE_LEARNING_NO_OPEN=1 时跳过）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, PORT } from './config.mjs';
import { listAdapters, getActiveAdapterInfo } from './adapters/index.mjs';
import { createPlatformLaunchers } from './platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'Vibe Learning';
const notes = [];

// 1. 检测可用 Agent CLI
const adapters = listAdapters(ROOT);
const available = adapters.filter((a) => a.available);
const active = getActiveAdapterInfo(ROOT);

if (available.length) {
  console.log(`检测到可用 Agent：${available.map((a) => `${a.label} (${a.id})`).join('、')}`);
  console.log(`当前默认选用：${active.label} (${active.id})`);
} else {
  notes.push('暂未检测到已安装的 Agent CLI。请安装并登录以下任意一个后即可使用：claude / agy / codex / gemini / opencode。');
}

// 2. 创建数据目录与平台启动器
fs.mkdirSync(ROOT, { recursive: true });
const { created, notes: launchNotes, openCmd } = createPlatformLaunchers({
  here: HERE,
  dataDir: ROOT,
  appName: NAME,
});
notes.push(...launchNotes);
for (const c of created) console.log(`已创建入口：${c}`);

// 3. 启动服务并打开浏览器
let up = false;
if (!process.env.VIBE_LEARNING_NO_OPEN) {
  try {
    openCmd();
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        const res = await fetch(`http://127.0.0.1:${PORT}/__vl`, { signal: AbortSignal.timeout(500) });
        up = (await res.json())?.app === 'vibe-learning';
      } catch { /* 等待启动 */ }
    }
  } catch { /* 见下方提示 */ }
  if (!up) notes.push(`未能自动打开首页，可手动运行：node "${path.join(HERE, 'serve.mjs')}"（日志在 ${path.join(ROOT, 'server.log')}）。`);
}

// 4. 打印用法
const displayData = ROOT.startsWith(os.homedir()) ? '~' + ROOT.slice(os.homedir().length) : ROOT;
console.log(`
✓ Vibe Learning 已就绪。${up ? `浏览器已打开 http://127.0.0.1:${PORT}/` : ''}

怎么启动 / 停止
  · 启动并打开首页：node "${path.join(HERE, 'serve.mjs')}"
  · 关闭后台服务：  node "${path.join(HERE, 'serve.mjs')}" stop

切换 Agent 或模型
  · 在 ${path.join(displayData, 'config.json')} 中写入，例如：
    { "agent": "agy", "model": "", "effort": "high" }
  · 也支持环境变量临时指定：VIBE_LEARNING_AGENT=claude|agy|codex|gemini|opencode
${notes.length ? '\n注意事项\n' + notes.map((n) => '  · ' + n).join('\n') + '\n' : ''}`);
