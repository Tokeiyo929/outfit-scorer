# Auto-upload the outfit-scorer miniprogram to WeChat after each git commit on main.
# Requires: Node.js, miniprogram-ci (npm install -g miniprogram-ci),
# and the upload private key from mp.weixin.qq.com saved locally.
#
# Install (once, as current user):
#   powershell -ExecutionPolicy Bypass -File ci\install-git-hook.ps1
#
# Uninstall: re-run with -Remove

param(
  [string]$PrivateKeyPath = '',
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $PrivateKeyPath) { $PrivateKeyPath = Join-Path $repo 'ci\profiles\private.wxd40973d90aa34b31.key' }
$hookPath = Join-Path $repo '.git\hooks\post-commit'
$scriptBody = @'
#!/bin/sh
# outfit-scorer auto upload to WeChat (installed by ci/install-git-hook.ps1)
if [ "$(git rev-parse --abbrev-ref HEAD)" = "main" ]; then
  powershell.exe -ExecutionPolicy Bypass -NoProfile -File "ci/upload-on-commit.ps1" -PrivateKeyPath __KEY__ >/dev/null 2>&1 &
fi
exit 0
'@

if ((Test-Path -LiteralPath $hookPath) -and
    ((Get-Content -LiteralPath $hookPath -Raw) -notmatch 'outfit-scorer auto upload')) {
  throw "Unrelated post-commit hook found at $hookPath. Keep it or merge the scripts manually."
}

if ($Remove) {
  if (Test-Path $hookPath) { Remove-Item $hookPath -Force }
  Write-Host 'post-commit hook removed.'
  exit 0
}

if (-not (Test-Path $PrivateKeyPath)) {
  Write-Warning "Private key not found at $PrivateKeyPath"
  Write-Host "Download the upload key: mp.weixin.qq.com -> 开发管理 -> 开发设置 -> 小程序代码上传 -> 生成并下载代码上传密钥"
  Write-Host "Then save it to $PrivateKeyPath"
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $PrivateKeyPath) | Out-Null
  Write-Host "Directory created. Put the key file there and re-run this script."
}

# Pass the local key path as one shell argument, even when it contains spaces.
$quotedKey = "'" + [IO.Path]::GetFullPath($PrivateKeyPath).Replace("'", "'\''") + "'"
$scriptBody = $scriptBody.Replace('__KEY__', $quotedKey)

# Write bash hook — 必须无 BOM + LF，否则 shebang 解析失败
[IO.File]::WriteAllText($hookPath, $scriptBody.Replace("`r`n", "`n"), (New-Object Text.UTF8Encoding($false)))
Write-Host "Hook installed. Every commit on 'main' will upload the miniprogram to WeChat."
Write-Host "Log: ci\output\upload-on-commit.log"
