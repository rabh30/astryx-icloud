# Sets the Astryx version everywhere it is recorded, so the app, engine and installer agree.
#   powershell -ExecutionPolicy Bypass -File scripts/set-version.ps1 1.1.0
# Use a higher number for every build you hand out: x.y.Z for fixes, x.Y.0 for new features.
param([Parameter(Mandatory = $true)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent

function Update-VersionLine([string]$relPath, [string]$pattern, [string]$replacement) {
  $path = Join-Path $root $relPath
  $text = [IO.File]::ReadAllText($path)
  $regex = [regex]::new($pattern, [Text.RegularExpressions.RegexOptions]::Multiline)
  if (-not $regex.IsMatch($text)) { throw "No version found in $relPath" }
  $text = $regex.Replace($text, $replacement, 1)
  [IO.File]::WriteAllText($path, $text, [Text.UTF8Encoding]::new($false))
  Write-Host "  $relPath -> $Version"
}

Update-VersionLine "package.json" '^  "version": "[^"]+"' "  `"version`": `"$Version`""
Update-VersionLine "src-tauri\tauri.conf.json" '^  "version": "[^"]+"' "  `"version`": `"$Version`""
Update-VersionLine "src-tauri\Cargo.toml" '^version = "[^"]+"' "version = `"$Version`""
Update-VersionLine "engine\pyproject.toml" '^version = "[^"]+"' "version = `"$Version`""
Update-VersionLine "engine\astryx_engine\__init__.py" '^__version__ = "[^"]+"' "__version__ = `"$Version`""
