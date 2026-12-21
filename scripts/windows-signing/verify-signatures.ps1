# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========

<#
.SYNOPSIS
Fails when the Windows release files are not Authenticode-signed.

.DESCRIPTION
Checks the NSIS installer(s) in the release folder, win-unpacked\Eigent.exe and
the .exe files electron-builder signs in app.asar.unpacked. Each must have a
Valid signature with a timestamp. Prints the signer so the build log shows
which publisher users will see.
#>
[CmdletBinding()]
param(
  [string]$ReleaseDir = 'release'
)

$ErrorActionPreference = 'Stop'

$files = @()
$files += Get-ChildItem -Path $ReleaseDir -Filter '*.exe' -File
$unpacked = Join-Path $ReleaseDir 'win-unpacked'
$files += Get-Item -Path (Join-Path $unpacked 'Eigent.exe')
$asarUnpacked = Join-Path $unpacked 'resources\app.asar.unpacked'
if (Test-Path $asarUnpacked) {
  $files += Get-ChildItem -Path $asarUnpacked -Filter '*.exe' -File -Recurse
}

if (-not ($files | Where-Object { $_.Name -like '*.Setup.*.exe' })) {
  throw "No installer (*.Setup.*.exe) found in $ReleaseDir."
}

$failed = @()
foreach ($file in $files) {
  $signature = Get-AuthenticodeSignature -FilePath $file.FullName
  $signer = if ($signature.SignerCertificate) { $signature.SignerCertificate.Subject } else { '-' }
  $timestamped = $null -ne $signature.TimeStamperCertificate
  Write-Host ("{0,-10} timestamp={1,-5} {2}`n           signer: {3}" -f $signature.Status, $timestamped, $file.FullName, $signer)
  if ($signature.Status -ne 'Valid' -or -not $timestamped) {
    $failed += $file.FullName
  }
}

if ($failed.Count -gt 0) {
  throw "Unsigned or invalid Windows files:`n  $($failed -join "`n  ")"
}
Write-Host "All $($files.Count) Windows files are signed and timestamped."
