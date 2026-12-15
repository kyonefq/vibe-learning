// 跨平台配置层、文件锁重试与 serve.mjs 启停集成测试（Ubuntu / Windows / macOS 通用）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config.mjs';
import { renameSyncWithRetry, renameAsyncWithRetry } from '../platform.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-platform-test-'));

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('config: merges legacy settings.json, config.json, and env overrides', () => {
  const root = path.join(tmpDir, 'cfg');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ readAnywhere: true }));
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ agent: 'codex', model: 'gpt-5' }));

  const cfg1 = loadConfig(root, {});
  assert.equal(cfg1.readAnywhere, true);
  assert.equal(cfg1.agent, 'codex');
  assert.equal(cfg1.model, 'gpt-5');

  const cfg2 = loadConfig(root, { VIBE_LEARNING_AGENT: 'gemini', VIBE_LEARNING_EFFORT: 'medium' });
  assert.equal(cfg2.agent, 'gemini');
  assert.equal(cfg2.effort, 'medium');
});

test('platform: renameSyncWithRetry and renameAsyncWithRetry work cleanly', async () => {
  const a = path.join(tmpDir, 'a.txt');
  const b = path.join(tmpDir, 'b.txt');
  const c = path.join(tmpDir, 'c.txt');
  fs.writeFileSync(a, 'ok');
  renameSyncWithRetry(a, b);
  assert.equal(fs.readFileSync(b, 'utf8'), 'ok');
  await renameAsyncWithRetry(b, c);
  assert.equal(fs.readFileSync(c, 'utf8'), 'ok');
});

test('serve.mjs: starts in background, serves /__vl healthcheck, and stops cleanly', async () => {
  const dataDir = path.join(tmpDir, 'srv-data');
  const port = 4200 + Math.floor(Math.random() * 500);
  const env = {
    ...process.env,
    VIBE_LEARNING_HOME: dataDir,
    VIBE_LEARNING_PORT: String(port),
    VIBE_LEARNING_NO_OPEN: '1',
  };

  try {
    execFileSync(process.execPath, [path.join(HERE, 'serve.mjs')], { env, stdio: 'pipe' });
    const res = await fetch(`http://127.0.0.1:${port}/__vl`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.app, 'vibe-learning');
    assert.ok(Array.isArray(body.adapters));
    assert.ok(body.adapters.length >= 5);

    // 验证 /api/config 读写持久化
    const put = await fetch(`http://127.0.0.1:${port}/api/config`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({ agent: 'codex', model: 'gpt-5' }),
    });
    assert.equal(put.status, 200);
    const updated = await put.json();
    assert.equal(updated.active.id, 'codex');
    assert.equal(updated.active.model, 'gpt-5');
  } finally {
    execFileSync(process.execPath, [path.join(HERE, 'serve.mjs'), 'stop'], { env, stdio: 'pipe' });
  }
});
