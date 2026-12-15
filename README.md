# Vibe Learning（跨平台 · 多 Agent 适配版）

> 本仓库基于原项目 [**Tasihi89/vibe-learning**](https://github.com/Tasihi89/vibe-learning)（MIT License）改造与增强。
> 原版仅支持 macOS + Claude Code；本衍生版在保留原版极简界面、零第三方 npm 依赖和本地隐私特性的前提下，补充了 **Windows / macOS / Linux 三端支持** 与 **多 Agent CLI 统一适配层**。

想学什么，写一句话。AI 回答你的时候，会一边讲一边把背后的道理画成一张分步 SVG 图：有哪几样东西、它们怎么连、背后是哪条规律。

![首页：写一句想学的](docs/images/home.png)

![一步步翻的图：每页出一个变化，讲它的话就画在旁边](docs/images/step.png)

![翻到最后，整张图连起来](docs/images/answer.png)

---

## 相比原版新增了什么

1. **三端跨平台（Windows / macOS / Linux）**：
   - 新增统一平台层 `platform.mjs`（三端打开浏览器、Windows 隐藏后台黑框、进程树清理、防 Windows 文件锁报错的重命名重试、三端快捷方式/启动器）。
   - 提供 `install.sh`（macOS / Linux 通用）与 `install.ps1`（Windows PowerShell 一键安装）。
   - 配套 GitHub Actions 三端矩阵 CI（Ubuntu / Windows / macOS 自动校验）。
2. **多 Agent CLI 统一适配层（`adapters/`）**：
   - 支持 **Claude Code**、**Antigravity CLI (`agy`)**、**Codex CLI**、**Gemini CLI**、**OpenCode**。
   - **自动检测 + 首页下拉切换**：未配置时按本机已安装的 CLI 自动启用（保留 Claude Code 优先兼容），首页顶部可直接切换 Agent 并自动保存至 `~/.vibe-learning/config.json`。
   - **不编造模型列表**：各 CLI 直接跟随你在对应工具中配置的真实默认模型（也支持通过 `config.json` 或环境变量 `VIBE_LEARNING_MODEL` 按需指定）。
3. **社区问题顺手修复**：
   - Claude Code 适配器改用 `--setting-sources ''` 替代已废弃的 `--safe-mode`。

---

## 支持的 Agent CLI

至少在本机安装并登录以下任意一个 CLI 即可使用：

| Agent ID | 对应工具 | 特点说明 |
|---|---|---|
| `claude` | [Claude Code](https://claude.com/claude-code) | 原版默认，支持最细粒度的工具白名单沙箱（默认 `opus`） |
| `agy` | Antigravity CLI (`agy`) | 原生流式 NDJSON + `--sandbox` 权限隔离 |
| `codex` | OpenAI Codex CLI (`codex`) | 通过 `codex exec --json` 调用，使用沙箱隔离 |
| `gemini` | Google Gemini CLI (`gemini`) | 通过 `--output-format stream-json` 调用 |
| `opencode` | [OpenCode](https://opencode.ai) | 开源跨平台；**只有 DeepSeek / OpenAI 兼容 API Key 或本地 Ollama 时推荐用它**，自带完整工具调用 |

> **关于画图质量（重要提醒）**：分步 SVG 图对模型的指令服从度要求很高（需同时输出合法 JSON、算准 SVG 坐标并正确标注 `<g data-step>` / `<g data-say>` 分层）。如果遇到翻页后图为空白或排版错乱，通常不是程序 Bug，请切换到能力更强的推理模型。

---

## 安装与启动

### 方式一：一键安装脚本

**macOS / Linux：**
```bash
curl -fsSL https://raw.githubusercontent.com/kyonefq/vibe-learning/main/install.sh | bash
```

**Windows（PowerShell）：**
```powershell
irm https://raw.githubusercontent.com/kyonefq/vibe-learning/main/install.ps1 | iex
```

脚本会自动检测 Node.js（低于 18 会下载独立便携版，不污染系统）、检测已安装的 Agent CLI、生成桌面入口并打开浏览器首页。

### 方式二：手动克隆运行（Node.js >= 18）

```bash
git clone https://github.com/kyonefq/vibe-learning.git
cd vibe-learning
node serve.mjs        # 后台启动服务并打开浏览器 http://127.0.0.1:4178/
node serve.mjs stop   # 关闭后台服务
node serve.mjs run    # 前台运行（查看实时日志）
```

---

## 配置与切换 Agent

学习记录与用户配置统一存放在 `~/.vibe-learning/`（与程序代码分离，更新代码不会覆盖你的数据与配置）。

- **网页切换**：在首页顶部的 `Agent` 下拉框直接选择，自动写入 `~/.vibe-learning/config.json`。
- **手动配置**（`~/.vibe-learning/config.json`，全部字段可选）：
  ```json
  {
    "agent": "agy",
    "readAnywhere": false
  }
  ```
- **环境变量临时覆盖**：
  - `VIBE_LEARNING_AGENT`：指定适配器（`claude` / `agy` / `codex` / `gemini` / `opencode`）
  - `VIBE_LEARNING_MODEL`：可选，指定传给对应 CLI 的模型名
  - `VIBE_LEARNING_EFFORT`：可选，指定推理强度（仅支持该参数的 CLI 生效）
  - `VIBE_LEARNING_PORT`：自定义服务端口（默认 `4178`）
  - `VIBE_LEARNING_HOME`：自定义数据目录（默认 `~/.vibe-learning`）

---

## 安全边界说明

- **数据完全本地化**：所有问答、笔记、资料只保存在 `~/.vibe-learning/`。
- **权限差异**：原版 Claude Code 与 `agy` 支持较细粒度的文件读写限制（默认仅允许读本项目目录与 `sources`，仅允许往 `files/` 写入，禁用终端命令）；其他 CLI 适配器遵循各自原生沙箱策略，具体行为以对应 CLI 版本为准。

---

## 开发与测试

```bash
npm test   # 运行离线模拟 CLI 单元测试与跨平台服务启停测试（零 Token 消耗）
```

---

## 致谢与开源协议

- 感谢原作者 [Tasihi89/vibe-learning](https://github.com/Tasihi89/vibe-learning) 设计的学习体验、分步 SVG 规范与极简架构。
- 跨平台与多 Agent 适配过程中，参考了上游仓库社区 PR 的实践思路与踩坑经验（包括 PR #10、#12、#14、#19、#22）。
- 本项目沿用原仓库的 **MIT License**，详见 [LICENSE](LICENSE)。
