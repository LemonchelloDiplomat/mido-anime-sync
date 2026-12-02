$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $root "src-tauri\installer\sidebar.png"
$outputPath = Join-Path $root "src-tauri\installer\sidebar.bmp"

if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
    throw "Installer artwork is missing: $sourcePath"
}

$source = [System.Drawing.Image]::FromFile($sourcePath)
$bitmap = $null
$graphics = $null

try {
    $bitmap = New-Object System.Drawing.Bitmap(
        164,
        314,
        [System.Drawing.Imaging.PixelFormat]::Format24bppRgb
    )
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $graphics.DrawImage($source, 0, 0, 164, 314)
    $bitmap.Save($outputPath, [System.Drawing.Imaging.ImageFormat]::Bmp)
}
finally {
    if ($graphics) { $graphics.Dispose() }
    if ($bitmap) { $bitmap.Dispose() }
    $source.Dispose()
}

Write-Host "Prepared Mido Anime Sync NSIS sidebar artwork: $outputPath"
