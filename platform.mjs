// 跨平台系统层（macOS / Windows / Linux）：打开浏览器、后台进程、进程停止、防文件锁重命名与快捷方式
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
    // cmd 的 start 命令需要转义 &，避免带查询参数的链接被截断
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

function writable(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}

// 各平台桌面入口与启动器生成
export function createPlatformLaunchers({ here, dataDir, appName = 'Vibe Learning', env = process.env }) {
  const notes = [];
  const created = [];

  if (process.platform === 'darwin') {
    const appDir = env.VIBE_LEARNING_APP_DIR || (writable('/Applications') ? '/Applications' : path.join(os.homedir(), 'Applications'));
    const desktop = env.VIBE_LEARNING_DESKTOP || path.join(os.homedir(), 'Desktop');
    const appPath = path.join(appDir, `${appName}.app`);
    fs.mkdirSync(appDir, { recursive: true });
    execFileSync(process.execPath, [path.join(here, 'mac', 'make-app.mjs'), appDir], { stdio: 'inherit' });
    created.push(appPath);

    const link = path.join(desktop, appName);
    try {
      let st = null;
      try { st = fs.lstatSync(link); } catch { /* 不存在 */ }
      if (st && st.isSymbolicLink()) fs.unlinkSync(link);
      if (!st || st.isSymbolicLink()) {
        fs.symlinkSync(appPath, link);
        created.push(link);
      }
    } catch {
      notes.push(`桌面快捷方式未创建（无权限），可在「应用程序」里找到 ${appName}。`);
    }
    return { created, notes, openCmd: () => execFileSync('/usr/bin/open', [appPath]) };
  }

  if (process.platform === 'win32') {
    const binDir = path.join(dataDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const cmdPath = path.join(binDir, 'vibe-learning.cmd');
    const servePath = path.join(here, 'serve.mjs');
    const cmdBody = `@echo off\r\n"${process.execPath}" "${servePath}" %*\r\n`;
    fs.writeFileSync(cmdPath, cmdBody, 'utf8');
    created.push(cmdPath);

    const desktop = env.VIBE_LEARNING_DESKTOP || path.join(os.homedir(), 'Desktop');
    if (fs.existsSync(desktop)) {
      const lnkPath = path.join(desktop, `${appName}.lnk`);
      const psEsc = (s) => String(s).replace(/'/g, "''");
      const psScript = [
        '$ws = New-Object -ComObject WScript.Shell;',
        `$sc = $ws.CreateShortcut('${psEsc(lnkPath)}');`,
        `$sc.TargetPath = '${psEsc(process.execPath)}';`,
        `$sc.Arguments = '"${psEsc(servePath)}"';`,
        `$sc.WorkingDirectory = '${psEsc(here)}';`,
        '$sc.WindowStyle = 7;',
        '$sc.Save();',
      ].join(' ');
      try {
        execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], { stdio: 'ignore', windowsHide: true });
        created.push(lnkPath);
      } catch {
        notes.push(`桌面快捷方式未能自动生成，可直接运行：${cmdPath}`);
      }
    }
    return { created, notes, openCmd: () => execFileSync(process.execPath, [servePath], { stdio: 'inherit', windowsHide: true }) };
  }

  // Linux：生成命令行包装脚本，若有标准桌面应用目录则顺手写 .desktop
  const binDir = path.join(dataDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const shPath = path.join(binDir, 'vibe-learning');
  const servePath = path.join(here, 'serve.mjs');
  fs.writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${servePath}" "$@"\n`, { mode: 0o755 });
  created.push(shPath);

  const appsDir = env.VIBE_LEARNING_APP_DIR || path.join(os.homedir(), '.local', 'share', 'applications');
  try {
    fs.mkdirSync(appsDir, { recursive: true });
    const desktopFile = path.join(appsDir, 'vibe-learning.desktop');
    const content = [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${appName}`,
      'Comment=AI visual learning companion',
      `Exec="${process.execPath}" "${servePath}"`,
      'Terminal=false',
      'Categories=Education;Development;',
      '',
    ].join('\n');
    fs.writeFileSync(desktopFile, content, 'utf8');
    created.push(desktopFile);
  } catch {
    notes.push(`未写入桌面菜单项，可随时运行：${shPath}`);
  }
  return { created, notes, openCmd: () => execFileSync(process.execPath, [servePath], { stdio: 'inherit' }) };
}
