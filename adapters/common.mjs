// 各 Agent 适配器共用的系统提示、工具状态文案、错误归类与跨平台进程终止
import { execFile } from 'node:child_process';

export const SYSTEM_PROMPT = '你在学习者自己电脑上的学习页面里当导师。回答格式、规则和材料都在用户消息里，严格照着做。';

export function narrowScopeNote(agentLabel = 'AI 助手') {
  return `\n\n这台电脑上，你只读得到这个学习项目的文件夹，和材料里列出的资料路径，别处的文件读不到。学习者想让你读他电脑上别的文件，可以在数据目录的 config.json（或 settings.json）里把 readAnywhere 设为 true（或在 ${agentLabel} 里开启该权限）。`;
}

// 将各家 CLI 的工具调用事件统一翻译成页面上的简短中文状态
export function toolStatus(name, input) {
  const n = String(name ?? '').toLowerCase();
  const i = input && typeof input === 'object' ? input : {};
  const fileArg = i.file_path || i.path || i.Path || i.TargetFile || i.AbsolutePath || '';
  const base = (f) => String(f ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
  const cut = (v) => {
    const t = String(v ?? '');
    return t.length > 40 ? t.slice(0, 40) + '…' : t;
  };

  if (['read', 'read_file', 'view_file'].includes(n)) return '在读 ' + (base(fileArg) || '文件');
  if (['grep', 'grep_search'].includes(n)) return '在搜「' + cut(i.pattern || i.Query || i.query) + '」';
  if (['glob', 'find_by_name', 'list_dir'].includes(n)) return '在找文件 ' + cut(i.pattern || i.Pattern || base(fileArg));
  if (['websearch', 'search_web', 'web_search'].includes(n)) return '在网上搜「' + cut(i.query || i.Query) + '」';
  if (['webfetch', 'read_url_content', 'web_fetch'].includes(n)) {
    const rawUrl = i.url || i.Url || '';
    try { return '在看网页 ' + new URL(rawUrl).host; } catch { return '在看网页'; }
  }
  if (['write', 'edit', 'write_file', 'write_to_file', 'edit_file', 'replace_file_content'].includes(n)) {
    return '在存 ' + (base(fileArg) || '文件');
  }
  return '在查资料';
}

export function errorCode(msg) {
  const s = String(msg ?? '');
  if (/not logged in|log ?in|\/login|auth|credential|api key|401|unauthenticated/i.test(s)) return 'session_expired';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|Unable to connect|fetch failed|network|socket hang up|timed? ?out/i.test(s)) return 'network';
  if (/rate.?limit|usage limit|limit reached|overloaded|quota|429|529/i.test(s)) return 'rate_limited';
  if (/prompt is too long|too long|context length/i.test(s)) return 'prompt_too_large';
  return 'upstream_error';
}

// 跨平台终止子进程（Windows 下用 taskkill /T /F 避免残留子进程）
export function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32' && child.pid) {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  } else {
    try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
  }
}

// Windows 下启动 .cmd / .bat 包装脚本时需要 shell: true，并隐藏黑色控制台窗口
export function spawnOptions(bin, cwd, env) {
  const needShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin);
  return { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...(needShell ? { shell: true } : {}) };
}

// 为不支持独立 --system-prompt 的 CLI 拼接系统指令与权限约束
export function wrapPromptWithScope(prompt, { agentLabel, tools, readAnywhere }) {
  const hasTools = tools === 'learn' || tools === 'research';
  const scopeNote = !hasTools
    ? '\n\n本次不要调用任何工具，直接按要求输出。'
    : (!readAnywhere ? narrowScopeNote(agentLabel) : '') + (tools === 'learn'
      ? '\n\n只能往当前目录的 files/ 里保存文件，不要修改 topic.json 或 data/，不要执行终端命令。'
      : '\n\n本次只需调研并输出 JSON，不要修改或创建任何文件，不要执行终端命令。');
  return SYSTEM_PROMPT + scopeNote + '\n\n' + prompt;
}
