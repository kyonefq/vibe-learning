// 跨平台配置解析、按 Agent 数据隔离、Skill 挂载与服务热切集成测试（Ubuntu / Windows / macOS 通用）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, resolveDataDir, loadConfig } from '../config.mjs';
import { renameSyncWithRetry, renameAsyncWithRetry, mountAgentSkills } from '../platform.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-platform-test-'));

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('config: parses CLI args and isolates default data dir per agent', () => {
  const parsed = parseCliArgs(['run', '--agent', 'Codex', '--model=gpt-5', '--effort', 'high', '--port', '4288']);
  assert.equal(parsed.cmd, 'run');
  assert.equal(parsed.agent, 'codex');
  assert.equal(parsed.model, 'gpt-5');
  assert.equal(parsed.effort, 'high');
  assert.equal(parsed.port, 4288);

  const agyDir = resolveDataDir('agy', { env: {} });
  const codexDir = resolveDataDir('codex', { env: {} });
  assert.notEqual(agyDir, codexDir);
  assert.ok(agyDir.endsWith(path.join('.vibe-learning', 'agy')));
  assert.ok(codexDir.endsWith(path.join('.vibe-learning', 'codex')));
});

test('config: merges legacy settings.json, config.json, env, and CLI overrides', () => {
  const root = path.join(tmpDir, 'cfg');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ readAnywhere: true }));
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ agent: 'codex', model: 'm1' }));

  const cfg1 = loadConfig({ root, env: {} });
  assert.equal(cfg1.readAnywhere, true);
  assert.equal(cfg1.agent, 'codex');
  assert.equal(cfg1.model, 'm1');

  const cfg2 = loadConfig({ root, env: { VIBE_LEARNING_MODEL: 'm2' }, overrides: { model: 'm3' } });
  assert.equal(cfg2.model, 'm3');
});

test('platform: renameSyncWithRetry, renameAsyncWithRetry, and mountAgentSkills work cleanly', async () => {
  const a = path.join(tmpDir, 'a.txt');
  const b = path.join(tmpDir, 'b.txt');
  const c = path.join(tmpDir, 'c.txt');
  fs.writeFileSync(a, 'ok');
  renameSyncWithRetry(a, b);
  assert.equal(fs.readFileSync(b, 'utf8'), 'ok');
  await renameAsyncWithRetry(b, c);
  assert.equal(fs.readFileSync(c, 'utf8'), 'ok');

  // 模拟本机装有 .claude 和 .codex 的家目录
  const fakeHome = path.join(tmpDir, 'fake-home');
  fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, '.codex'), { recursive: true });
  const { mounted, skipped } = mountAgentSkills({ here: HERE, homeDir: fakeHome });
  assert.equal(skipped.length, 0);
  assert.deepEqual(mounted.map((m) => m.agent).sort(), ['claude', 'codex']);
  assert.ok(fs.existsSync(path.join(fakeHome, '.claude', 'skills', 'vibe-learning', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(fakeHome, '.codex', 'skills', 'vibe-learning', 'SKILL.md')));
});

test('serve.mjs: follows launching --agent/--model and smoothly restarts when switched', async () => {
  const port = 4200 + Math.floor(Math.random() * 500);
  const homeA = path.join(tmpDir, 'srv-agy');
  const homeB = path.join(tmpDir, 'srv-codex');
  const baseEnv = { ...process.env, VIBE_LEARNING_NO_OPEN: '1' };

  try {
    execFileSync(process.execPath, [
      path.join(HERE, 'serve.mjs'),
      '--agent', 'agy', '--model', 'model-a', '--home', homeA, '--port', String(port),
    ], { env: baseEnv, stdio: 'pipe' });

    const r1 = await (await fetch(`http://127.0.0.1:${port}/__vl`)).json();
    assert.equal(r1.app, 'vibe-learning');
    assert.equal(r1.agent, 'agy');
    assert.equal(r1.model, 'model-a');
    assert.equal(r1.root, homeA);

    // 换一个 Agent 与模型在同一端口唤醒，服务应自动平滑重启并切换数据目录
    execFileSync(process.execPath, [
      path.join(HERE, 'serve.mjs'),
      '--agent', 'codex', '--model', 'model-b', '--home', homeB, '--port', String(port),
    ], { env: baseEnv, stdio: 'pipe' });

    const r2 = await (await fetch(`http://127.0.0.1:${port}/__vl`)).json();
    assert.equal(r2.agent, 'codex');
    assert.equal(r2.model, 'model-b');
    assert.equal(r2.root, homeB);
    assert.notEqual(r2.pid, r1.pid);
  } finally {
    execFileSync(process.execPath, [path.join(HERE, 'serve.mjs'), 'stop', '--port', String(port)], { env: baseEnv, stdio: 'pipe' });
  }
});
