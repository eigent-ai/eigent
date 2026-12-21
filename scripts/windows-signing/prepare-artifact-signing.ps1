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
Prepares Azure Artifact Signing for config/win-sign.cjs.

.DESCRIPTION
Downloads SignTool (Microsoft.Windows.SDK.BuildTools) and the Artifact Signing
dlib (Microsoft.ArtifactSigning.Client) from nuget.org at pinned versions,
checks their SHA-256, writes metadata.json, and exports WIN_SIGNTOOL_PATH,
WIN_SIGN_DLIB_PATH and WIN_SIGN_METADATA_PATH. In GitHub Actions they go to
GITHUB_ENV for the later steps; elsewhere they are set for this session.

The dlib needs the .NET 10 runtime (actions/setup-dotnet in the workflow).
Credentials are not handled here: the build step passes AZURE_TENANT_ID,
AZURE_CLIENT_ID and AZURE_CLIENT_SECRET to the dlib.
#>
[CmdletBinding()]
param(
  [string]$Endpoint = $env:ARTIFACT_SIGNING_ENDPOINT,
  [string]$AccountName = $env:ARTIFACT_SIGNING_ACCOUNT_NAME,
  [string]$CertificateProfileName = $env:ARTIFACT_SIGNING_CERTIFICATE_PROFILE,
  [string]$ToolsDir
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$packages = @(
  @{
    Id      = 'Microsoft.Windows.SDK.BuildTools'
    Version = '10.0.26100.9457'
    Sha256  = '4c2e0d85f3490e7f7c065c35b4c47fe913b1bc9627e9711ae349b2cdc7edc791'
  },
  @{
    Id      = 'Microsoft.ArtifactSigning.Client'
    Version = '1.0.151'
    Sha256  = '35375a4bc4e1102da729fc3d8d9925f774c3baae6b8b7ff6398d948ca9ab0d8a'
  }
)

foreach ($setting in @(
    @{ Name = 'ARTIFACT_SIGNING_ENDPOINT'; Value = $Endpoint },
    @{ Name = 'ARTIFACT_SIGNING_ACCOUNT_NAME'; Value = $AccountName },
    @{ Name = 'ARTIFACT_SIGNING_CERTIFICATE_PROFILE'; Value = $CertificateProfileName }
  )) {
  if ([string]::IsNullOrWhiteSpace($setting.Value)) {
    throw "$($setting.Name) is not set."
  }
}

# The dlib only accepts regional endpoints such as https://neu.codesigning.azure.net
if ($Endpoint -notmatch '^https://[a-z0-9]+\.codesigning\.azure\.net/?$') {
  throw "ARTIFACT_SIGNING_ENDPOINT '$Endpoint' is not an Artifact Signing endpoint (https://<region>.codesigning.azure.net)."
}

if ([string]::IsNullOrWhiteSpace($ToolsDir)) {
  $base = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
  $ToolsDir = Join-Path $base 'artifact-signing'
}
New-Item -ItemType Directory -Force -Path $ToolsDir | Out-Null

function Install-PinnedPackage($package) {
  $id = $package.Id.ToLowerInvariant()
  $version = $package.Version
  $archive = Join-Path $ToolsDir "$id.$version.zip"
  $target = Join-Path $ToolsDir "$id.$version"
  $url = "https://api.nuget.org/v3-flatcontainer/$id/$version/$id.$version.nupkg"

  Write-Host "Downloading $($package.Id) $version"
  Invoke-WebRequest -Uri $url -OutFile $archive -UseBasicParsing

  $actual = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash.ToLowerInvariant()
  if ($actual -ne $package.Sha256) {
    throw "$($package.Id) $version SHA-256 is $actual, expected $($package.Sha256)."
  }

  if (Test-Path $target) { Remove-Item -Recurse -Force $target }
  Expand-Archive -Path $archive -DestinationPath $target
  return $target
}

$sdkDir = Install-PinnedPackage $packages[0]
$clientDir = Install-PinnedPackage $packages[1]

$signtool = Get-ChildItem -Path (Join-Path $sdkDir 'bin') -Recurse -Filter 'signtool.exe' |
  Where-Object { $_.Directory.Name -eq 'x64' } |
  Select-Object -First 1
if (-not $signtool) { throw "signtool.exe (x64) not found in $sdkDir." }

$dlib = Join-Path $clientDir 'bin\x64\Azure.CodeSigning.Dlib.dll'
if (-not (Test-Path $dlib)) { throw "Azure.CodeSigning.Dlib.dll (x64) not found in $clientDir." }

# EnvironmentCredential (AZURE_TENANT_ID / AZURE_CLIENT_ID / AZURE_CLIENT_SECRET)
# is the sign-in used in CI. The other DefaultAzureCredential sources are
# excluded so a missing secret fails fast instead of probing the runner.
$metadataPath = Join-Path $ToolsDir 'metadata.json'
@{
  Endpoint               = $Endpoint.TrimEnd('/')
  CodeSigningAccountName = $AccountName
  CertificateProfileName = $CertificateProfileName
  ExcludeCredentials     = @(
    'ManagedIdentityCredential',
    'WorkloadIdentityCredential',
    'SharedTokenCacheCredential',
    'VisualStudioCredential',
    'VisualStudioCodeCredential',
    'AzurePowerShellCredential',
    'AzureDeveloperCliCredential',
    'InteractiveBrowserCredential'
  )
} | ConvertTo-Json | Set-Content -Path $metadataPath -Encoding utf8

$exports = [ordered]@{
  WIN_SIGNTOOL_PATH      = $signtool.FullName
  WIN_SIGN_DLIB_PATH     = (Resolve-Path $dlib).Path
  WIN_SIGN_METADATA_PATH = (Resolve-Path $metadataPath).Path
}
foreach ($name in $exports.Keys) {
  Write-Host "$name=$($exports[$name])"
  if ($env:GITHUB_ENV) {
    "$name=$($exports[$name])" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
  }
  Set-Item -Path "Env:$name" -Value $exports[$name]
}
