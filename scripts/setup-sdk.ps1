param(
    [switch]$ForceReclone
)

$ErrorActionPreference = "Stop"

$ExpectedCommit = "a56f3e936396de8689c2fc8667ad7306765eee9f"
$RepoUrl = "https://github.com/openmetaearth/meta-earth-js-sdk.git"
$SdkDir = Join-Path $PSScriptRoot "..\vendor\meta-earth-js-sdk"

if ($ForceReclone -and (Test-Path $SdkDir)) {
    Write-Host "Removing existing SDK directory..."
    Remove-Item -Recurse -Force $SdkDir
}

if (-not (Test-Path $SdkDir)) {
    Write-Host "Cloning $RepoUrl into $SdkDir..."
    git clone $RepoUrl $SdkDir
    if ($LASTEXITCODE -ne 0) { throw "git clone failed" }
}

Push-Location $SdkDir
try {
    git fetch origin
    git checkout $ExpectedCommit
    if ($LASTEXITCODE -ne 0) { throw "git checkout $ExpectedCommit failed" }

    $ActualCommit = (git rev-parse HEAD).Trim()
    if ($ActualCommit -ne $ExpectedCommit) {
        throw "Commit mismatch! Expected $ExpectedCommit, got $ActualCommit"
    }
    Write-Host "Verified SDK commit: $ActualCommit"
}
finally {
    Pop-Location
}

Write-Host "Installing SDK dependencies (--legacy-peer-deps)..."
npm.cmd install --legacy-peer-deps --prefix $SdkDir
if ($LASTEXITCODE -ne 0) { throw "npm install failed" }

Write-Host "Building meta-earth-js-sdk..."
npm.cmd run build --prefix $SdkDir
if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }

Write-Host "SDK setup completed successfully at commit $ExpectedCommit."
