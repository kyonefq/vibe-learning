// 多 Agent 适配器离线单元测试（使用模拟 CLI 脚本验证各家 JSONL 流式解析、状态翻译与错误处理）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as claude from '../adapters/claude.mjs';
import * as agy from '../adapters/agy.mjs';
import * as codex from '../adapters/codex.mjs';
import * as gemini from '../adapters/gemini.mjs';
import * as opencode from '../adapters/opencode.mjs';
import * as workbuddy from '../adapters/workbuddy.mjs';
import * as dsh from '../adapters/dsh.mjs';
import { resolveRuntime } from '../adapters/index.mjs';

function makeMockCli(dir, name, lines, { exitCode = 0, stderr = '' } = {}) {
  const scriptPath = path.join(dir, `${name}.mjs`);
  const body = `#!/usr/bin/env node
import fs from 'node:fs';
// 消费完 stdin，避免父进程写管道触发 EPIPE
fs.readFileSync(0, 'utf8');
const lines = ${JSON.stringify(lines)};
for (const l of lines) process.stdout.write(JSON.stringify(l) + '\\n');
if (${JSON.stringify(stderr)}) process.stderr.write(${JSON.stringify(stderr)});
process.exit(${exitCode});
`;
  fs.writeFileSync(scriptPath, body, { mode: 0o755 });
  if (process.platform === 'win32') {
    const cmdPath = path.join(dir, `${name}.cmd`);
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
    return cmdPath;
  }
  return scriptPath;
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-adapter-test-'));

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('claude adapter: parses tool_use status + text_delta + result', async () => {
  const bin = makeMockCli(tmpDir, 'mock-claude', [
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'WebSearch', input: { query: 'MCP protocol' } }] } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '第一段' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '第二段' } } },
    { type: 'result', subtype: 'success', is_error: false, result: '第一段第二段' },
  ]);
  const deltas = [];
  const statuses = [];
  const res = await claude.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'learn',
    agentCfg: { bin },
    onDelta: (d) => deltas.push(d),
    onStatus: (s) => statuses.push(s),
  }).done;

  assert.equal(res.error, undefined);
  assert.equal(res.text, '第一段第二段');
  assert.equal(res.agent, 'claude');
  assert.deepEqual(deltas, ['第一段', '第二段']);
  assert.deepEqual(statuses, ['在网上搜「MCP protocol」']);
});

test('agy adapter: parses step_update tool + text_delta + result', async () => {
  const bin = makeMockCli(tmpDir, 'mock-agy', [
    { event: 'step_update', step_update: { step_index: 1, step_type: 'tool', tool_name: 'search_web', tool_info: { name: 'search_web', parameters: { query: 'Tool Calling' } } } },
    { event: 'step_update', step_update: { step_index: 2, step_type: 'agent_response', text_delta: '你好' } },
    { event: 'step_update', step_update: { step_index: 2, step_type: 'agent_response', text_delta: '世界' } },
    { event: 'result', result: { status: 'SUCCESS', response: '你好世界' } },
  ]);
  const deltas = [];
  const statuses = [];
  const res = await agy.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'learn',
    agentCfg: { bin },
    onDelta: (d) => deltas.push(d),
    onStatus: (s) => statuses.push(s),
  }).done;

  assert.equal(res.error, undefined);
  assert.equal(res.text, '你好世界');
  assert.equal(res.agent, 'agy');
  assert.deepEqual(deltas, ['你好', '世界']);
  assert.deepEqual(statuses, ['在网上搜「Tool Calling」']);
});

test('codex adapter: parses web_search status + agent_message + turn.completed', async () => {
  const bin = makeMockCli(tmpDir, 'mock-codex', [
    { type: 'item.started', item: { id: 'item_1', type: 'web_search' } },
    { type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: '{"t":"text","md":"结论"}' } },
    { type: 'turn.completed', turn: { status: 'completed' } },
  ]);
  const deltas = [];
  const statuses = [];
  const res = await codex.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'learn',
    agentCfg: { bin },
    onDelta: (d) => deltas.push(d),
    onStatus: (s) => statuses.push(s),
  }).done;

  assert.equal(res.error, undefined);
  assert.equal(res.text, '{"t":"text","md":"结论"}');
  assert.equal(res.agent, 'codex');
  assert.deepEqual(deltas, ['{"t":"text","md":"结论"}']);
  assert.deepEqual(statuses, ['在网上搜资料']);
});

test('gemini adapter: parses tool_use + message deltas + result', async () => {
  const bin = makeMockCli(tmpDir, 'mock-gemini', [
    { type: 'tool_use', tool_name: 'read_file', parameters: { file_path: '/tmp/demo.md' } },
    { type: 'message', role: 'assistant', content: '前半句', delta: true },
    { type: 'message', role: 'assistant', content: '后半句', delta: true },
    { type: 'result', status: 'success' },
  ]);
  const deltas = [];
  const statuses = [];
  const res = await gemini.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'learn',
    agentCfg: { bin },
    onDelta: (d) => deltas.push(d),
    onStatus: (s) => statuses.push(s),
  }).done;

  assert.equal(res.error, undefined);
  assert.equal(res.text, '前半句后半句');
  assert.equal(res.agent, 'gemini');
  assert.deepEqual(deltas, ['前半句', '后半句']);
  assert.deepEqual(statuses, ['在读 demo.md']);
});

test('opencode adapter: parses tool_use + text chunks', async () => {
  const bin = makeMockCli(tmpDir, 'mock-opencode', [
    { type: 'tool_use', part: { tool: 'write', state: { status: 'completed', input: { file_path: 'files/note.md' } } } },
    { type: 'text', part: { type: 'text', text: 'A' } },
    { type: 'text', part: { type: 'text', text: 'B' } },
  ]);
  const deltas = [];
  const statuses = [];
  const res = await opencode.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'learn',
    agentCfg: { bin },
    onDelta: (d) => deltas.push(d),
    onStatus: (s) => statuses.push(s),
  }).done;

  assert.equal(res.error, undefined);
  assert.equal(res.text, 'AB');
  assert.equal(res.agent, 'opencode');
  assert.deepEqual(deltas, ['A', 'B']);
  assert.deepEqual(statuses, ['在存 note.md']);
});

test('error classification: detects auth error cleanly', async () => {
  const bin = makeMockCli(tmpDir, 'mock-err', [], { exitCode: 1, stderr: 'Error: 401 unauthorized, please login' });
  const res = await claude.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'none',
    agentCfg: { bin },
  }).done;

  assert.equal(res.error, 'session_expired');
});

test('workbuddy adapter: parses codebuddy stream-json + supports codebuddy alias', async () => {
  const rt = resolveRuntime({ env: {}, overrides: { agent: 'codebuddy' } });
  assert.equal(rt.info.id, 'workbuddy');

  const bin = makeMockCli(tmpDir, 'mock-codebuddy', [
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'README.md' } }] } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '一步' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '到位' } } },
    { type: 'result', subtype: 'success', is_error: false, result: '一步到位' },
  ]);
  const deltas = [];
  const statuses = [];
  const res = await workbuddy.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'learn',
    agentCfg: { bin },
    onDelta: (d) => deltas.push(d),
    onStatus: (s) => statuses.push(s),
  }).done;

  assert.equal(res.error, undefined);
  assert.equal(res.text, '一步到位');
  assert.equal(res.agent, 'workbuddy');
  assert.deepEqual(deltas, ['一步', '到位']);
  assert.deepEqual(statuses, ['在读 README.md']);
});

test('dsh adapter: parses headless jsonl tool_call + text + final', async () => {
  const bin = makeMockCli(tmpDir, 'mock-dsh', [
    { type: 'session', sessionId: 'session-test', cwd: tmpDir },
    { type: 'tool_call', callId: 'c1', tool: 'web_search', input: { query: 'DSH headless' } },
    { type: 'text', text: 'DSH 回答' },
    { type: 'final', sessionId: 'session-test', reason: 'stop', text: 'DSH 回答' },
  ]);
  const deltas = [];
  const statuses = [];
  const res = await dsh.start({
    prompt: 'hello',
    cwd: tmpDir,
    tools: 'learn',
    agentCfg: { bin, model: 'workbuddy-global/deepseek-v4.1-flash' },
    onDelta: (d) => deltas.push(d),
    onStatus: (s) => statuses.push(s),
  }).done;

  assert.equal(res.error, undefined);
  assert.equal(res.text, 'DSH 回答');
  assert.equal(res.agent, 'dsh');
  assert.equal(res.model, 'workbuddy-global/deepseek-v4.1-flash');
  assert.deepEqual(deltas, ['DSH 回答']);
  assert.deepEqual(statuses, ['在网上搜「DSH headless」']);
});

test('dsh adapter: auto-selects headless profile that has required provider plugin', () => {
  const fakeDsh = path.join(tmpDir, 'fake-dsh-home');
  fs.mkdirSync(path.join(fakeDsh, 'profiles', 'headless'), { recursive: true });
  fs.mkdirSync(path.join(fakeDsh, 'profiles', 'worker'), { recursive: true });
  fs.mkdirSync(path.join(fakeDsh, 'profiles', 'web'), { recursive: true });

  fs.writeFileSync(path.join(fakeDsh, 'profiles', 'headless', 'package.json'), JSON.stringify({
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } },
  }));
  fs.writeFileSync(path.join(fakeDsh, 'profiles', 'worker', 'package.json'), JSON.stringify({
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', 'dsh-connect-workbuddy'] } },
  }));
  fs.writeFileSync(path.join(fakeDsh, 'profiles', 'web', 'cordis.patch.yml'), [
    '- id: agent-default-model',
    '  config:',
    '    provider: workbuddy-global',
    '    model: hy4flash-free',
    '- id: dsh-connect-workbuddy',
    '  name: dsh-connect-workbuddy',
    '  config:',
    '    providers:',
    '      workbuddy-global: {}',
  ].join('\n'));

  const picked = dsh.pickHeadlessProfile({ env: { DSH_HOME: fakeDsh } });
  assert.equal(picked, 'worker');
  assert.equal(dsh.findProviderPluginPackage('workbuddy-global', fakeDsh), 'dsh-connect-workbuddy');
});
