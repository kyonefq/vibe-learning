---
name: vibe-learning
description: >-
  跨平台多 Agent 图解学习页（支持 Windows / macOS / Linux，以及 Claude Code / Antigravity / Codex / Gemini CLI / OpenCode / WorkBuddy / DSH）。
  当用户说「/vibe-learning」「打开 Vibe Learning」「打开学习页」「用 vibe-learning 学 X」「让 Vibe Learning 能读我电脑上的文件」「关闭学习页」时使用。
---

# Vibe Learning（跨平台 · 多 Agent Skill）

本工具作为一个纯粹的 **Agent Skill** 运行：由你（当前正在和用户对话的 Agent）拉起本地服务并打开浏览器页面。学习页会**严格跟随你当前的 Agent 与当前模型**，且每个 Agent 的学习记录默认隔离在 `~/.vibe-learning/<agent>/` 下，互不干扰。

---

## 启动学习页（必须遵守的规则）

1. **明确传入你自己的 `--agent` 标识**：
   - Claude Code → `--agent claude`
   - Antigravity (`agy`) → `--agent agy`
   - OpenAI Codex CLI → `--agent codex`
   - Google Gemini CLI → `--agent gemini`
   - OpenCode → `--agent opencode`
   - WorkBuddy / CodeBuddy → `--agent workbuddy`（也支持 `--agent codebuddy`）
   - DeepSeek Harness (DSH) → `--agent dsh`（模型若含厂商前缀可传 `--model provider/model`）
     - **DSH 渠道插件启动前自检**：`adapters/dsh.mjs` 会自动扫描 `$DSH_HOME/profiles/` 选用已装对应渠道插件的无头 profile；若你当前对话使用的是第三方模型渠道插件（装在 `web` profile 中），且本机没有任何带 `@deepseek-ai/dsh-headless` 的 profile 安装该插件，先在启动服务前执行一次 `dsh plugin --profile headless add <插件包名>` 补齐，再拉起 `serve.mjs`（只需补装一次，不要在网页问答中途安装）。

2. **跟随当前对话的真实模型（严禁编造模型名）**：
   - 如果你能明确读到当前对话正在使用的**真实模型 ID**（例如来自运行时环境变量、会话配置或明确上下文），在启动命令中传入 `--model <真实模型ID>`（以及可选 `--effort <强度>`）。
   - 如果拿不到确切的模型 ID，**绝不要猜测或编造**，直接省略 `--model`，让对应 CLI 自动使用其自身当前配置的模型。
   - 如果用户在同一个 Agent 里换了模型并重新唤醒本 Skill，再次执行启动命令即可：服务检测到模型变化会自动平滑重启并切到新模型。

3. **执行启动命令**（将 `<SKILL_DIR>` 替换为本 `SKILL.md` 所在目录）：
   ```bash
   node "<SKILL_DIR>/serve.mjs" --agent <你的agent_id> [--model <真实模型ID>]
   ```
   - `serve.mjs` 会自动在后台启动本机服务（默认 `http://127.0.0.1:4178/`）并在 macOS / Windows / Linux 上自动打开浏览器首页。
   - 如果当前宿主有内置浏览器工具（如 Kettu / IDE 内置浏览器），可在启动时附带 `VIBE_LEARNING_NO_OPEN=1` 再直接用内置浏览器打开 `http://127.0.0.1:4178/`。

4. **如果用户直接说「用 vibe-learning 学 <某主题>」**：
   - 先用上面的命令拉起服务，确认 `http://127.0.0.1:4178/__vl` 返回 HTTP 200；
   - 然后向 `POST http://127.0.0.1:4178/api/new`（带头 `Content-Type: application/json` 与 `Origin: http://127.0.0.1:4178`）发送 `{"q":"<用户想学的内容>"}`，拿到 `slug` 后打开 `http://127.0.0.1:4178/<slug>/?ask=<URL编码后的问题>`。

---

## 其他常见操作

- **关闭后台服务**：
  ```bash
  node "<SKILL_DIR>/serve.mjs" stop
  ```
- **允许学习页里的 AI 读取整台电脑的文件**（仅当用户明确提出「让 Vibe Learning 能读我电脑上的文件」时）：
  1. 先提醒风险：网页里的 AI 会上网查资料，放开全盘只读后存在提示词注入读取本机其他文件的风险（仍不能执行命令，也不能往项目 `files/` 以外写文件）。
  2. 用户确认后，在对应 Agent 的数据目录 `~/.vibe-learning/<agent>/config.json` 中写入 `{ "readAnywhere": true }`（保留已有字段）。
- **数据隔离说明**：
  - 不同 Agent 的学习记录分别保存在 `~/.vibe-learning/<agent>/` 下，彼此独立。
