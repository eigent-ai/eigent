# Throwaway review run 2 for PR #2336: a fresh install of the PR build and its
# first launch, with the final code's setup screen recorded each second.
param([string]$New, [string]$Out)
$ErrorActionPreference = 'Continue'
$Out = (New-Item -ItemType Directory -Force $Out).FullName
. "$PSScriptRoot\lib.ps1"
$script:LogFile = Join-Path $Out 'run2.log'
Log ("Windows " + [Environment]::OSVersion.Version + ", screen " + [System.Windows.Forms.Screen]::PrimaryScreen.Bounds)
Log '== fresh install of the PR build'
$p = Start-Process $New -PassThru
Start-Sleep 8
$top = [W32]::TopWindows([uint32]$p.Id) | Select-Object -First 1
Log ("first page: " + [W32]::InstallerState($top)); [void](Shot $Out 'fresh-00-first-page' -Emit)
[W32]::Click($top, 1)
Watch-Installer $p 'fresh' $Out 1
Log "after fresh install: $((Uninstall-Entry).DisplayVersion)"
$env:OFFLINE = '1'
node --experimental-websocket "$PSScriptRoot\app-firstlaunch.mjs" (Join-Path $Out 'fresh') 'fresh'
Corner-Check 'fresh' $Out
# A second launch: nothing to copy, only the engine start.
Stop-Eigent
Start-Process (Join-Path $env:LOCALAPPDATA 'Programs\Eigent\Eigent.exe') | Out-Null
node --experimental-websocket "$PSScriptRoot\app-firstlaunch.mjs" (Join-Path $Out 'second') 'second'
Stop-Eigent
Log '== done'
