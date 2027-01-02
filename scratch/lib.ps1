# Throwaway helpers for the PR #2336 review run. No secrets.
if (-not ('W32' -as [type])) { Add-Type -Path "$PSScriptRoot\win32.cs" }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$script:LogFile = $null
function Log($m) {
  $l = "{0:HH:mm:ss.f} {1}" -f (Get-Date), $m
  if ($script:LogFile) { $l | Out-File -FilePath $script:LogFile -Append -Encoding utf8 }
  Write-Host $l
}
# Prints an image into the job log as base64 JPEG (artifacts can't be read back).
function Emit-Image($Path, $Name) {
  if (-not (Test-Path $Path)) { return }
  $img = [System.Drawing.Image]::FromFile((Resolve-Path $Path))
  $ms = New-Object System.IO.MemoryStream
  $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $p = New-Object System.Drawing.Imaging.EncoderParameters 1
  $p.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 72L
  $img.Save($ms, $enc, $p); $img.Dispose()
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  Write-Host "SHOT-BEGIN $Name"
  for ($i = 0; $i -lt $b64.Length; $i += 4000) { Write-Host ("SHOT-DATA " + $b64.Substring($i, [Math]::Min(4000, $b64.Length - $i))) }
  Write-Host "SHOT-END $Name"
}
function Shot($Out, $Name, [switch]$Emit) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap -ArgumentList $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $path = Join-Path $Out "$Name.png"
  $bmp.Save($path); $g.Dispose(); $bmp.Dispose()
  if ($Emit) { Emit-Image $path $Name }
  return $path
}
function Uninstall-Entry {
  Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' |
    ForEach-Object { $k = $_; Get-ItemProperty $_.PSPath | Add-Member -PassThru NoteProperty KeyName $k.PSChildName } |
    Where-Object { $_.DisplayName -like 'Eigent*' } | Select-Object -First 1
}
function Stop-Eigent {
  Get-Process | Where-Object {
    $_.Path -and ($_.Path -like (Join-Path $env:LOCALAPPDATA 'Programs\Eigent\*') -or $_.Path -like (Join-Path $env:USERPROFILE '.eigent\*'))
  } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
  Start-Sleep 4
}
# Follows one interactive installer run. Logs each change of the status text,
# marquee and page; photographs each change (printed to the log when it is a
# new status text). At the finish page clicks button $FinishClick (0: none).
function Watch-Installer($Proc, $Label, $Out, [int]$FinishClick, [int]$TimeoutMin = 20) {
  $last = ''; $lastLog = [DateTime]::MinValue; $started = Get-Date; $n = 0; $texts = @{}
  while (-not $Proc.HasExited) {
    $top = [W32]::TopWindows([uint32]$Proc.Id) | Select-Object -First 1
    if ($top) {
      $state = [W32]::InstallerState($top)
      $key = $state -replace ' \| pos=\d+', ''
      $secs = [int]((Get-Date) - $started).TotalSeconds
      if ($key -ne $last) {
        Log "$Label ${secs}s $state"
        $last = $key; $n++
        $status = ($state -split ' \| ')[0]
        $emit = -not $texts.ContainsKey($status); $texts[$status] = 1
        Start-Sleep -Milliseconds 400
        [void](Shot $Out ("{0}-{1:D2}-{2}s" -f $Label, $n, $secs) -Emit:$emit)
        $lastLog = Get-Date
      } elseif (((Get-Date) - $lastLog).TotalSeconds -ge 20) {
        Log "$Label ${secs}s $state"; $lastLog = Get-Date
      }
      if ($state -like 'page without progress bar*' -and $state -like '*Finish*') {
        Start-Sleep 2
        if ($FinishClick -gt 0) { Log "$Label clicking Finish"; [W32]::Click($top, $FinishClick) }
        return
      }
    }
    if (((Get-Date) - $started).TotalMinutes -gt $TimeoutMin) { Log "$Label timed out"; [void](Shot $Out "$Label-timeout" -Emit); return }
    Start-Sleep -Milliseconds 600
  }
  Log "$Label installer exited with $($Proc.ExitCode) after $([int]((Get-Date) - $started).TotalSeconds)s"
}
function Corner-Check($Label, $Out) {
  foreach ($proc in Get-Process -Name Eigent -ErrorAction SilentlyContinue) {
    foreach ($h in [W32]::TopWindows([uint32]$proc.Id)) {
      $r = New-Object W32+RECT; [void][W32]::GetWindowRect($h, [ref]$r)
      if (($r.Right - $r.Left) -lt 200 -or ($r.Bottom - $r.Top) -lt 200) { continue }
      Log "$Label corner: pid=$($proc.Id) title='$([W32]::Text($h))' $([W32]::Corner($h))"
      # Restore so the corner is not hidden by a maximized window, then photograph the top-right corner.
      [void][W32]::ShowWindow($h, 9); [void][W32]::MoveWindow($h, 60, 60, 860, 600, $true); [void][W32]::SetForegroundWindow($h); Start-Sleep 2
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap -ArgumentList $b.Width, $b.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
      $r2 = New-Object W32+RECT; [void][W32]::GetWindowRect($h, [ref]$r2)
      Log "$Label corner: window after restore $($r2.Left),$($r2.Top),$($r2.Right),$($r2.Bottom)"
      $size = 56; $zoom = 6
      $crop = New-Object System.Drawing.Bitmap -ArgumentList ($size * $zoom), ($size * $zoom)
      $cg = [System.Drawing.Graphics]::FromImage($crop)
      $cg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
      $src = New-Object System.Drawing.Rectangle -ArgumentList ([Math]::Min($r2.Right, $b.Width) - $size + 8), ([Math]::Max($r2.Top, 0) - 8), $size, $size
      $cg.DrawImage($bmp, (New-Object System.Drawing.Rectangle -ArgumentList 0, 0, ($size * $zoom), ($size * $zoom)), $src, [System.Drawing.GraphicsUnit]::Pixel)
      $p = Join-Path $Out "$Label-corner.png"; $crop.Save($p)
      $cg.Dispose(); $crop.Dispose(); $g.Dispose(); $bmp.Dispose()
      Emit-Image $p "$Label-corner"
      return
    }
  }
  Log "$Label corner: no Eigent window"
}
