# Build build/icon.ico from ui/logo.png. Requires: npm install --no-save png-to-ico
param(
  [string]$Logo = (Join-Path $PSScriptRoot '..\ui\logo.png'),
  [string]$Root = (Split-Path $PSScriptRoot -Parent)
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Bitmap]::FromFile((Resolve-Path $Logo))
$tmpdir = Join-Path $PSScriptRoot '.icon-tmp'
if (Test-Path $tmpdir) { Remove-Item $tmpdir -Recurse -Force }
New-Item -ItemType Directory -Path $tmpdir | Out-Null
foreach ($s in 16, 24, 32, 48, 64, 128, 256) {
  $bmp = New-Object System.Drawing.Bitmap $s, $s
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = 'HighQualityBicubic'
  $g.DrawImage($src, 0, 0, $s, $s)
  $g.Dispose()
  $bmp.Save((Join-Path $tmpdir "icon-$s.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}
$src.Dispose()
$pto = Join-Path $Root 'node_modules\png-to-ico'
if (-not (Test-Path $pto)) {
  Push-Location $Root
  npm install --no-save png-to-ico 2>&1 | Out-Null
  Pop-Location
}
node (Join-Path $PSScriptRoot 'make-icon.mjs')