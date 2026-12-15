// 跨平台系统层（macOS / Windows / Linux）：打开浏览器、后台进程、进程停止、防文件锁重命名与 Skill 挂载
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile, execFileSync } from 'node:child_process';

const RETRYABLE_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'EMFILE', 'ENFILE']);
const sleepSyncBuf = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(sleepSyncBuf, 0, 0, ms);
}

// 跨平台打开浏览器（兼容 Win / Mac / Linux）
export function openBrowser(url) {
  const target = String(url ?? '');
  if (!target) return;
  if (process.platform === 'darwin') {
    execFile('open', [target], () => {});
  } else if (process.platform === 'win32') {
    const escaped = target.replace(/&/g, '^&');
    spawn('cmd', ['/c', 'start', '', escaped], {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    }).unref();
  } else {
    execFile('xdg-open', [target], () => {});
  }
}

// 跨平台后台启动常驻服务（Windows 下隐藏黑色控制台窗口）
export function spawnDetached(execPath, args, logFd) {
  const child = spawn(execPath, args, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  return child;
}

// 跨平台关闭指定 PID 进程
export function stopProcess(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      return;
    } catch { /* 回退到 process.kill */ }
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch { /* 已退出 */ }
}

// 同步重命名（带短重试，规避 Windows 下临时文件或刚关闭句柄的 EPERM/EBUSY）
export function renameSyncWithRetry(src, dest, { retries = 10, delayMs = 50 } = {}) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (e) {
      if (i >= retries || !RETRYABLE_FS_CODES.has(e?.code)) throw e;
      sleepSync(delayMs);
    }
  }
}

// 异步重命名（删项目/删备注时，等待 Windows 释放已终止子进程的目录锁）
export async function renameAsyncWithRetry(src, dest, { retries = 15, delayMs = 80 } = {}) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (e) {
      if (i >= retries || !RETRYABLE_FS_CODES.has(e?.code)) throw e;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

// 常见 Agent CLI 的 Skill 目录约定（仅在对应 Agent 配置根目录已存在时自动挂载）
export function skillTargets(homeDir = os.homedir()) {
  return [
    { agent: 'claude', root: path.join(homeDir, '.claude'), dir: path.join(homeDir, '.claude', 'skills', 'vibe-learning') },
    { agent: 'agy', root: path.join(homeDir, '.gemini', 'config'), dir: path.join(homeDir, '.gemini', 'config', 'skills', 'vibe-learning') },
    { agent: 'codex', root: path.join(homeDir, '.codex'), dir: path.join(homeDir, '.codex', 'skills', 'vibe-learning') },
    { agent: 'gemini', root: path.join(homeDir, '.gemini'), dir: path.join(homeDir, '.gemini', 'skills', 'vibe-learning') },
    { agent: 'workbuddy', root: path.join(homeDir, '.codebuddy'), dir: path.join(homeDir, '.codebuddy', 'skills', 'vibe-learning') },
    { agent: 'workbuddy-app', root: path.join(homeDir, '.workbuddy'), dir: path.join(homeDir, '.workbuddy', 'skills', 'vibe-learning') },
    { agent: 'dsh', root: path.join(homeDir, '.dsh'), dir: path.join(homeDir, '.dsh', 'skills', 'vibe-learning') },
    { agent: 'agents', root: path.join(homeDir, '.agents'), dir: path.join(homeDir, '.agents', 'skills', 'vibe-learning') },
  ];
}

// 将本目录安全挂载到本机已存在的 Agent skills 目录（Windows 优先目录联接 junction，无需管理员权限）
export function mountAgentSkills({ here, homeDir = os.homedir() }) {
  const src = path.resolve(here);
  const mounted = [];
  const skipped = [];

  for (const t of skillTargets(homeDir)) {
    if (!fs.existsSync(t.root)) continue;
    const dest = path.resolve(t.dir);
    if (dest === src) {
      mounted.push({ agent: t.agent, path: dest, mode: 'in-place' });
      continue;
    }
    try {
      let st = null;
      try { st = fs.lstatSync(dest); } catch { /* 不存在 */ }
      if (st) {
        if (st.isSymbolicLink()) {
          const realTarget = path.resolve(path.dirname(dest), fs.readlinkSync(dest));
          if (realTarget === src) {
            mounted.push({ agent: t.agent, path: dest, mode: 'linked' });
            continue;
          }
          fs.unlinkSync(dest);
        } else {
          skipped.push({ agent: t.agent, path: dest, reason: '已存在非符号链接目录，未覆盖' });
          continue;
        }
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(src, dest, linkType);
      mounted.push({ agent: t.agent, path: dest, mode: linkType });
    } catch (e) {
      skipped.push({ agent: t.agent, path: dest, reason: e.message });
    }
  }
  return { mounted, skipped };
}
