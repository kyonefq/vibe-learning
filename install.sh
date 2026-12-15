#!/bin/bash
# Vibe Learning（跨平台多 Agent 版）：macOS / Linux 一键安装与更新
#
#   curl -fsSL https://raw.githubusercontent.com/kyonefq/vibe-learning/main/install.sh | bash
#
set -euo pipefail

main() {
  REPO="${VIBE_LEARNING_REPO:-kyonefq/vibe-learning}"
  BRANCH="${VIBE_LEARNING_BRANCH:-main}"
  DATA="${VIBE_LEARNING_HOME:-$HOME/.vibe-learning}"
  DIR="${VIBE_LEARNING_DIR:-$DATA/skill}"
  NODE_MAJOR=22

  step() { printf '\n▶ %s\n' "$*"; }
  fail() { printf '\n✗ 没装好：%s\n' "$*" >&2; exit 1; }

  OS="$(uname -s)"
  case "$OS" in
    Darwin) PLATFORM="darwin" ;;
    Linux)  PLATFORM="linux" ;;
    *)      fail "当前脚本支持 macOS 与 Linux；Windows 请使用 install.ps1。" ;;
  esac

  # ---------- 1. 检查已安装的 Agent CLI ----------
  step "检查本机已安装的 Agent CLI"
  FOUND_AGENTS=""
  for cli in claude agy codex gemini opencode codebuddy dsh; do
    BIN="$(command -v "$cli" 2>/dev/null || true)"
    for c in "$HOME/.local/bin/$cli" "$HOME/.claude/local/$cli" "$HOME/.gemini/antigravity/bin/$cli" "/opt/homebrew/bin/$cli" "/usr/local/bin/$cli"; do
      if [ -z "$BIN" ] && [ -x "$c" ]; then BIN="$c"; fi
    done
    if [ -n "$BIN" ]; then
      export PATH="$(dirname "$BIN"):$PATH"
      FOUND_AGENTS="${FOUND_AGENTS}${FOUND_AGENTS:+, }${cli} (${BIN})"
    fi
  done
  if [ -n "$FOUND_AGENTS" ]; then
    echo "  已检测到：$FOUND_AGENTS"
  else
    echo "  提示：暂未检测到 claude / agy / codex / gemini / opencode / codebuddy / dsh，安装会继续，装好任意一个 CLI 后即可使用。"
  fi

  # ---------- 2. 下载或更新程序 ----------
  step "获取 Vibe Learning"
  mkdir -p "$(dirname "$DIR")"
  if [ -e "$DIR" ] && [ ! -f "$DIR/serve.mjs" ]; then
    fail "$DIR 已经有别的东西了（不是 Vibe Learning）。挪走它再运行一次。"
  fi

  copy_dir() {
    mkdir -p "$2"
    if command -v rsync >/dev/null 2>&1; then
      rsync -a --delete --exclude .git --exclude local "$1/" "$2/"
    else
      (cd "$1" && tar --exclude=.git --exclude=local -cf - .) | (cd "$2" && tar -xf -)
    fi
  }

  has_git() {
    if [ "$PLATFORM" = "darwin" ]; then
      /usr/bin/xcode-select -p >/dev/null 2>&1 && command -v git >/dev/null 2>&1
    else
      command -v git >/dev/null 2>&1
    fi
  }

  if [ -n "${VIBE_LEARNING_SOURCE:-}" ]; then
    copy_dir "$VIBE_LEARNING_SOURCE" "$DIR"
    echo "  已从本地目录复制：$VIBE_LEARNING_SOURCE"
  elif [ -d "$DIR/.git" ] && has_git; then
    git -C "$DIR" pull --ff-only --quiet || fail "$DIR 里的文件改过，无法自动更新。请先处理本地改动后再更新。"
    echo "  已更新到最新"
  elif [ ! -e "$DIR" ] && has_git; then
    git clone --quiet --depth 1 -b "$BRANCH" "https://github.com/$REPO.git" "$DIR" \
      || fail "下载失败，请检查网络连接（需要代理时先打开代理）。"
    echo "  下载完成"
  else
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" | tar -xz -C "$TMP" \
      || fail "下载失败，请检查网络连接。"
    SRC="$(find "$TMP" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    [ -f "$SRC/serve.mjs" ] || fail "下载的压缩包结构异常。"
    copy_dir "$SRC" "$DIR"
    echo "  下载完成"
  fi

  # ---------- 3. 检查 Node >= 18 ----------
  step "检查 Node.js"
  node_ok() { [ -x "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 18 ]; }
  NODE=""
  if [ -z "${VIBE_LEARNING_NODE_DOWNLOAD:-}" ]; then
    for n in "$DATA/_node/bin/node" "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
      if [ -z "$NODE" ] && [ -n "$n" ] && node_ok "$n"; then NODE="$n"; fi
    done
  fi
  if [ -z "$NODE" ]; then
    case "$(uname -m)" in
      arm64|aarch64) ARCH=arm64 ;;
      x86_64|amd64)  ARCH=x64 ;;
      *) fail "不支持的 CPU 架构：$(uname -m)" ;;
    esac
    TMPN="$(mktemp -d)"
    got=""
    for base in "https://nodejs.org/dist/latest-v$NODE_MAJOR.x" "https://npmmirror.com/mirrors/node/latest-v$NODE_MAJOR.x"; do
      echo "  未找到 Node >= 18，从 $(echo "$base" | cut -d/ -f3) 下载独立版..."
      sums="$(curl -fsSL --retry 3 --retry-delay 2 --max-time 60 "$base/SHASUMS256.txt")" || continue
      file="$(printf '%s\n' "$sums" | awk -v a="${PLATFORM}-${ARCH}.tar.gz" '$2 ~ a"$" {print $2; exit}')"
      want="$(printf '%s\n' "$sums" | awk -v f="$file" '$2 == f {print $1; exit}')"
      [ -n "$file" ] && [ -n "$want" ] || continue
      curl -fsSL --retry 3 --retry-delay 2 --max-time 900 -o "$TMPN/$file" "$base/$file" || continue
      if command -v sha256sum >/dev/null 2>&1; then
        actual="$(sha256sum "$TMPN/$file" | awk '{print $1}')"
      else
        actual="$(shasum -a 256 "$TMPN/$file" | awk '{print $1}')"
      fi
      [ "$actual" = "$want" ] || { echo "  校验码不匹配，切换镜像源"; continue; }
      got="$TMPN/$file"; break
    done
    [ -n "$got" ] || fail "Node 下载失败，请手动安装 Node >= 18（https://nodejs.org）后重试。"
    rm -rf "$DATA/_node"; mkdir -p "$DATA/_node"
    tar -xzf "$got" -C "$DATA/_node" --strip-components 1
    rm -rf "$TMPN"
    NODE="$DATA/_node/bin/node"
    node_ok "$NODE" || fail "Node 安装后无法运行：$NODE"
  fi
  echo "  使用：$NODE ($("$NODE" -v))"

  # ---------- 4. 挂载 Skill ----------
  step "挂载 Vibe Learning Skill 到已安装的 Agent"
  "$NODE" "$DIR/setup.mjs"
}

main "$@"
