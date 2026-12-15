# Vibe Learning（跨平台多 Agent 版）：Windows 一键安装与更新
#
#   irm https://raw.githubusercontent.com/kyonefq/vibe-learning/main/install.ps1 | iex
#
$ErrorActionPreference = 'Stop'

$Repo = if ($env:VIBE_LEARNING_REPO) { $env:VIBE_LEARNING_REPO } else { 'kyonefq/vibe-learning' }
$Branch = if ($env:VIBE_LEARNING_BRANCH) { $env:VIBE_LEARNING_BRANCH } else { 'main' }
$DataDir = if ($env:VIBE_LEARNING_HOME) { $env:VIBE_LEARNING_HOME } else { Join-Path $HOME '.vibe-learning' }
$InstallDir = if ($env:VIBE_LEARNING_DIR) { $env:VIBE_LEARNING_DIR } else { Join-Path $DataDir 'skill' }
$NodeMajor = 22

function Write-Step($msg) { Write-Host "`n▶ $msg" -ForegroundColor Cyan }

Write-Step '检查本机已安装的 Agent CLI'
$found = @()
foreach ($cli in @('claude', 'agy', 'codex', 'gemini', 'opencode', 'codebuddy', 'dsh')) {
  $cmd = Get-Command $cli -ErrorAction SilentlyContinue
  if ($cmd) { $found += "$cli ($($cmd.Source))" }
}
if ($found.Count -gt 0) {
  Write-Host "  已检测到：$($found -join ', ')"
} else {
  Write-Host '  提示：暂未检测到 claude / agy / codex / gemini / opencode / codebuddy / dsh，安装会继续，装好任意一个 CLI 后即可使用。' -ForegroundColor Yellow
}

Write-Step '获取 Vibe Learning'
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
if ((Test-Path $InstallDir) -and -not (Test-Path (Join-Path $InstallDir 'serve.mjs'))) {
  throw "$InstallDir 已存在且不是 Vibe Learning 目录，请移走后重试。"
}

$hasGit = [bool](Get-Command git -ErrorAction SilentlyContinue)
if ($env:VIBE_LEARNING_SOURCE) {
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  robocopy $env:VIBE_LEARNING_SOURCE $InstallDir /MIR /XD .git local | Out-Null
  Write-Host "  已从本地目录复制：$env:VIBE_LEARNING_SOURCE"
} elseif ((Test-Path (Join-Path $InstallDir '.git')) -and $hasGit) {
  git -C $InstallDir pull --ff-only --quiet
  Write-Host '  已更新到最新'
} elseif (-not (Test-Path $InstallDir) -and $hasGit) {
  git clone --quiet --depth 1 -b $Branch "https://github.com/$Repo.git" $InstallDir
  Write-Host '  下载完成'
} else {
  $tmpZip = Join-Path ([System.IO.Path]::GetTempPath()) ("vl-" + [guid]::NewGuid().ToString('N') + '.zip')
  $tmpExtract = Join-Path ([System.IO.Path]::GetTempPath()) ("vl-" + [guid]::NewGuid().ToString('N'))
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$Repo/zip/refs/heads/$Branch" -OutFile $tmpZip
    Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force
    $src = Get-ChildItem -Directory $tmpExtract | Select-Object -First 1
    if (-not $src -or -not (Test-Path (Join-Path $src.FullName 'serve.mjs'))) {
      throw '下载的压缩包结构异常。'
    }
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    Copy-Item -Path (Join-Path $src.FullName '*') -Destination $InstallDir -Recurse -Force
    Write-Host '  下载完成'
  } finally {
    Remove-Item -Force -ErrorAction SilentlyContinue $tmpZip
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmpExtract
  }
}

Write-Step '检查 Node.js'
function Test-NodeOk($nodeExe) {
  if (-not $nodeExe -or -not (Test-Path $nodeExe)) { return $false }
  try {
    $ver = & $nodeExe -p 'process.versions.node.split(".")[0]' 2>$null
    return ([int]$ver -ge 18)
  } catch { return $false }
}

$nodeExe = $null
$bundledNode = Join-Path $DataDir '_node\node.exe'
if (-not $env:VIBE_LEARNING_NODE_DOWNLOAD) {
  if (Test-NodeOk $bundledNode) {
    $nodeExe = $bundledNode
  } else {
    $sysNode = Get-Command node -ErrorAction SilentlyContinue
    if ($sysNode -and (Test-NodeOk $sysNode.Source)) { $nodeExe = $sysNode.Source }
  }
}

if (-not $nodeExe) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $bases = @(
    "https://nodejs.org/dist/latest-v$NodeMajor.x",
    "https://npmmirror.com/mirrors/node/latest-v$NodeMajor.x"
  )
  $downloaded = $false
  foreach ($base in $bases) {
    try {
      Write-Host "  未找到 Node >= 18，尝试从 $base 下载独立版..."
      $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content -split "`n"
      $line = $sums | Where-Object { $_ -match "win-$arch\.zip$" } | Select-Object -First 1
      if (-not $line) { continue }
      $parts = ($line.Trim() -split '\s+')
      $wantHash = $parts[0].ToLower()
      $fileName = $parts[1]
      $zipPath = Join-Path ([System.IO.Path]::GetTempPath()) $fileName
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$fileName" -OutFile $zipPath
      $actualHash = (Get-FileHash -Algorithm SHA256 $zipPath).Hash.ToLower()
      if ($actualHash -ne $wantHash) {
        Remove-Item -Force $zipPath
        continue
      }
      $nodeRoot = Join-Path $DataDir '_node'
      if (Test-Path $nodeRoot) { Remove-Item -Recurse -Force $nodeRoot }
      $tmpNode = Join-Path ([System.IO.Path]::GetTempPath()) ("vlnode-" + [guid]::NewGuid().ToString('N'))
      Expand-Archive -Path $zipPath -DestinationPath $tmpNode -Force
      $inner = Get-ChildItem -Directory $tmpNode | Select-Object -First 1
      Move-Item -Path $inner.FullName -Destination $nodeRoot
      Remove-Item -Force -ErrorAction SilentlyContinue $zipPath
      Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $tmpNode
      $nodeExe = $bundledNode
      $downloaded = Test-NodeOk $nodeExe
      if ($downloaded) { break }
    } catch { continue }
  }
  if (-not $downloaded) {
    throw 'Node 下载失败，请手动安装 Node >= 18（https://nodejs.org）后重试。'
  }
}
Write-Host "  使用：$nodeExe ($(& $nodeExe -v))"

Write-Step '挂载 Vibe Learning Skill 到已安装的 Agent'
& $nodeExe (Join-Path $InstallDir 'setup.mjs')
