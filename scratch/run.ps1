# Throwaway review run for PR #2336 on a hosted Windows runner. No secrets.
# 1. public v1.0.15 installed and opened once (a user who has it)
# 2. installer status text in other languages (strings of all 11, UI in zh-CN / zh-TW / ar)
# 3. the update to the PR build, started the way electron-updater starts it
# 4. a real electron-updater update from the PR build, with the Windows notice
param([string]$Old, [string]$New, [string]$Out, [string]$MakeNsis)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force $Out | Out-Null
. "$PSScriptRoot\lib.ps1"
$script:LogFile = Join-Path $Out 'run.log'
$app = Join-Path $env:LOCALAPPDATA 'Programs\Eigent\Eigent.exe'
Log ("Windows " + [Environment]::OSVersion.Version + ", screen " + [System.Windows.Forms.Screen]::PrimaryScreen.Bounds + ", UI language " + (Get-UICulture).Name)

# ---- 1. v1.0.15 as a user has it
Log '== 1. installing public v1.0.15 silently'
$t = Get-Date
Start-Process $Old -ArgumentList '/S' -Wait
$e = Uninstall-Entry
Log ("v1.0.15 installed in {0:N0}s: {1} key={2}" -f ((Get-Date) - $t).TotalSeconds, $e.DisplayVersion, $e.KeyName)
Start-Process $app | Out-Null
node --experimental-websocket "$PSScriptRoot\app-firstlaunch.mjs" (Join-Path $Out 'v1015') 'v1015' 2>&1 | Where-Object { $_ -notmatch '^SHOT-' } | ForEach-Object { Write-Host "v1.0.15: $_" }
Corner-Check 'v1.0.15' $Out
Stop-Eigent

# ---- 2. installer text in other languages
Log '== 2. installer status text per language'
Push-Location "$PSScriptRoot\nsis"
& $MakeNsis -INPUTCHARSET UTF8 -V2 strings.nsi | Select-Object -Last 3 | ForEach-Object { Log "makensis: $_" }
Start-Process .\strings.exe -Wait
$got = Get-Content .\strings-out.txt -Encoding Unicode
# Expected: the quoted strings of each macro in build/installer.nsh, read as UTF-8.
$nsh = Get-Content "$PSScriptRoot\..\build\installer.nsh" -Raw -Encoding utf8
$ids = 1033, 1025, 1031, 3082, 1036, 1040, 1041, 1042, 1049, 2052, 1028
$macros = @{ 'removing' = 'eigentRemovingText'; 'unpacking-after-removal' = 'eigentUnpackingAfterRemovalText'; 'unpacking' = 'eigentUnpackingText'; 'finishing' = 'eigentFinishingText' }
$bad = 0; $checked = 0
foreach ($kind in $macros.Keys) {
  $m = [regex]::Match($nsh, "!macro $($macros[$kind]) OUT(.*?)!macroend", 'Singleline')
  $strings = [regex]::Matches($m.Groups[1].Value, '"([^"]*)"') | ForEach-Object { $_.Groups[1].Value }
  for ($i = 0; $i -lt $ids.Count; $i++) {
    $want = $strings[$i].Replace('$1', '1.0.15').Replace('${VERSION}', '1.0.16')
    $line = $got | Where-Object { $_ -like "$($ids[$i])|$kind|*" } | Select-Object -First 1
    $have = if ($line) { $line.Substring("$($ids[$i])|$kind|".Length) } else { '<missing>' }
    $checked++
    if ($have -ne $want) { $bad++; Log "MISMATCH $($ids[$i]) $kind`n  want: $want`n  have: $have" }
  }
}
Log "strings: $checked checked, $bad mismatches"
$got | Where-Object { $_ -match '^(2052|1028|1041)\|' } | ForEach-Object { Log "  $_" }
foreach ($lang in 2052, 1028, 1025) {
  & $MakeNsis -INPUTCHARSET UTF8 -V1 "-DLANGID=$lang" "-DUNINSTALL_APP_KEY=$($e.KeyName)" ui.nsi | Out-Null
  $p = Start-Process ".\ui-$lang.exe" -PassThru
  $seen = @{}; $start = Get-Date
  while (-not $p.HasExited -and ((Get-Date) - $start).TotalSeconds -lt 40) {
    $top = [W32]::TopWindows([uint32]$p.Id) | Select-Object -First 1
    if ($top) {
      $s = [W32]::InstallerState($top) -replace ' \| pos=\d+', ''
      if (-not $seen.ContainsKey($s)) { $seen[$s] = 1; Log "ui-$lang $s"; Start-Sleep -Milliseconds 500; [void](Shot $Out "ui-$lang-$($seen.Count)" -Emit) }
    }
    Start-Sleep -Milliseconds 300
  }
  Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
}
Pop-Location

# ---- 3. the update to the PR build, as electron-updater starts it
Log '== 3. update v1.0.15 -> PR build (--updated --force-run)'
$p = Start-Process $New -ArgumentList '--updated', '--force-run' -PassThru
Watch-Installer $p 'update' $Out 1
Log "after update: $((Uninstall-Entry).DisplayVersion)"
node --experimental-websocket "$PSScriptRoot\app-firstlaunch.mjs" (Join-Path $Out 'update') 'update'
Corner-Check 'v1.0.16' $Out
Stop-Eigent

# ---- 4. a real electron-updater update with the Windows notice
Log '== 4. electron-updater update from the PR build'
$feedLog = Join-Path $Out 'updater-feed.log'
$node = Start-Process node -ArgumentList "`"$PSScriptRoot\updater-feed.cjs`"", "`"$New`"", "`"$(Join-Path $Out 'feed')`"" -PassThru -NoNewWindow -RedirectStandardOutput $feedLog -RedirectStandardError "$feedLog.err"
$inst = $null; $start = Get-Date
while (-not $inst -and ((Get-Date) - $start).TotalMinutes -lt 14) {
  $inst = Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'Eigent*Setup*' -or $_.ExecutablePath -like '*eigent-updater*' } | Select-Object -First 1
  if (-not $inst) { Start-Sleep 1 }
}
if ($inst) {
  Log "installer started by the updater: $($inst.ExecutablePath) args: $($inst.CommandLine)"
  $p = Get-Process -Id $inst.ProcessId -ErrorAction SilentlyContinue
  if ($p) { Watch-Installer $p 'feed' $Out 1 }
  $relaunched = $null
  for ($i = 0; $i -lt 90 -and -not $relaunched; $i++) {
    Start-Sleep 1
    $relaunched = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'Eigent.exe' -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
  }
  if ($relaunched) { Log "Eigent running again: $($relaunched.CommandLine)"; Start-Sleep 20; [void](Shot $Out 'feed-relaunched' -Emit) } else { Log 'Eigent did not start again' }
} else { Log 'no installer process appeared' }
$node.WaitForExit(60000) | Out-Null
Get-Content $feedLog -ErrorAction SilentlyContinue | ForEach-Object { Write-Host $_ }
Get-Content "$feedLog.err" -ErrorAction SilentlyContinue | Select-Object -Last 30 | ForEach-Object { Write-Host "ERR $_" }
Stop-Eigent
Log '== done'
