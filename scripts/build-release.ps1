# Builds the Astryx installer from a clean checkout.
#   powershell -ExecutionPolicy Bypass -File scripts/build-release.ps1
# Output: src-tauri/target/release/bundle/nsis/*.exe (plus its .sig for in-app updates)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

Write-Host "1/4 Engine tests" -ForegroundColor Cyan
& engine\.venv\Scripts\python.exe -m pytest engine -q
if ($LASTEXITCODE -ne 0) { throw "Engine tests failed" }

Write-Host "2/4 Engine executable" -ForegroundColor Cyan
Push-Location engine
# OneDrive can hold files in the old build while it syncs, which makes PyInstaller's
# clean-up fail. Moving the folder aside works even then.
if (Test-Path dist\astryx-engine) {
  New-Item -ItemType Directory -Force build | Out-Null
  Move-Item dist\astryx-engine ("build\stale-engine-" + [DateTimeOffset]::Now.ToUnixTimeSeconds())
}
& .venv\Scripts\pyinstaller.exe astryx-engine.spec --noconfirm
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "PyInstaller failed" }
# Sign-in loads data files that PyInstaller can miss; prove the packaged engine has them.
& dist\astryx-engine\astryx-engine.exe --self-check
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "The packaged engine is missing files (self-check failed)" }
Pop-Location

Write-Host "3/4 Interface type check" -ForegroundColor Cyan
& npx tsc --noEmit -p .
if ($LASTEXITCODE -ne 0) { throw "Type check failed" }

Write-Host "4/4 Desktop app and installers" -ForegroundColor Cyan
# The update files are signed with the key in .secrets\ (see RELEASING.md).
if (Test-Path .secrets\updater.key) {
  $env:TAURI_SIGNING_PRIVATE_KEY = [IO.File]::ReadAllText((Join-Path $root ".secrets\updater.key"))
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [IO.File]::ReadAllText((Join-Path $root ".secrets\updater.key.password")).Trim()
} else {
  throw "The update files must be signed: put the key in .secrets\ first (see RELEASING.md)."
}
& npx tauri build
if ($LASTEXITCODE -ne 0) { throw "Tauri build failed" }

Get-ChildItem src-tauri\target\release\bundle -Recurse -Include *.exe, *.msi | Select-Object FullName, @{n = "MB"; e = { [math]::Round($_.Length / 1MB, 1) } }
