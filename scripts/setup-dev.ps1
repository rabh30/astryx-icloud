# One-time setup for development.
#   powershell -ExecutionPolicy Bypass -File scripts/setup-dev.ps1
# Needs: Python 3.12 (py launcher), Node 20+, Rust (stable, MSVC), WebView2.

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

if (-not (Test-Path engine\.venv)) {
  Write-Host "Creating the engine's Python environment" -ForegroundColor Cyan
  & py -3.12 -m venv engine\.venv
}
& engine\.venv\Scripts\python.exe -m pip install --upgrade pip
& engine\.venv\Scripts\python.exe -m pip install -e "engine[dev]"

Write-Host "Installing interface packages" -ForegroundColor Cyan
& npm install

Write-Host "Done. Try: npm run dev:engine (one terminal) and npm run dev (another), or npm run app:dev" -ForegroundColor Green
