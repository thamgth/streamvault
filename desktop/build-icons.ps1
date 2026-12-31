param(
    [Parameter(Mandatory=$true)][string]$SourceImage,
    [Parameter(Mandatory=$true)][string]$ProjectRoot
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

function Save-ResizedPng {
    param(
        [System.Drawing.Image]$Img,
        [int]$Size,
        [string]$OutPath
    )
    $dir = Split-Path -Parent $OutPath
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.DrawImage($Img, 0, 0, $Size, $Size)
    $g.Dispose()
    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

function Save-RoundPng {
    param(
        [System.Drawing.Image]$Img,
        [int]$Size,
        [string]$OutPath
    )
    $dir = Split-Path -Parent $OutPath
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.Clear([System.Drawing.Color]::Transparent)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddEllipse(0, 0, $Size, $Size)
    $g.SetClip($path)
    $g.DrawImage($Img, 0, 0, $Size, $Size)
    $g.Dispose()
    $path.Dispose()
    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
}

function Save-MultiSizeIco {
    param(
        [System.Drawing.Image]$Img,
        [int[]]$Sizes,
        [string]$OutPath
    )
    $dir = Split-Path -Parent $OutPath
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

    $pngBuffers = New-Object System.Collections.Generic.List[byte[]]
    foreach ($sz in $Sizes) {
        $bmp = New-Object System.Drawing.Bitmap($sz, $sz, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.DrawImage($Img, 0, 0, $sz, $sz)
        $g.Dispose()
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
        $pngBuffers.Add($ms.ToArray())
        $ms.Dispose()
    }

    $fs = [System.IO.File]::Create($OutPath)
    $bw = New-Object System.IO.BinaryWriter($fs)
    # ICONDIR header
    $bw.Write([uint16]0) # reserved
    $bw.Write([uint16]1) # type: icon
    $bw.Write([uint16]$Sizes.Count)

    $offset = 6 + (16 * $Sizes.Count)
    for ($i = 0; $i -lt $Sizes.Count; $i++) {
        $sz = $Sizes[$i]
        $len = $pngBuffers[$i].Length
        $dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
        $bw.Write($dim)       # width
        $bw.Write($dim)       # height
        $bw.Write([byte]0)    # palette colors
        $bw.Write([byte]0)    # reserved
        $bw.Write([uint16]1)  # color planes
        $bw.Write([uint16]32) # bits per pixel
        $bw.Write([uint32]$len)
        $bw.Write([uint32]$offset)
        $offset += $len
    }

    foreach ($buf in $pngBuffers) {
        $bw.Write($buf)
    }
    $bw.Flush()
    $bw.Dispose()
    $fs.Dispose()
}

$img = [System.Drawing.Image]::FromFile($SourceImage)
try {
    # Web & Assets icons
    Save-ResizedPng -Img $img -Size 1024 -OutPath (Join-Path $ProjectRoot "assets\icon-1024.png")
    Save-ResizedPng -Img $img -Size 512  -OutPath (Join-Path $ProjectRoot "public\icon-512.png")
    Save-ResizedPng -Img $img -Size 192  -OutPath (Join-Path $ProjectRoot "public\icon-192.png")
    Save-ResizedPng -Img $img -Size 128  -OutPath (Join-Path $ProjectRoot "public\icon-128.png")
    Save-MultiSizeIco -Img $img -Sizes @(16, 32, 48, 64, 128, 256) -OutPath (Join-Path $ProjectRoot "assets\streamvault.ico")

    # Android mipmap launcher icons
    $densities = @{
        "mipmap-mdpi"    = 48
        "mipmap-hdpi"    = 72
        "mipmap-xhdpi"   = 96
        "mipmap-xxhdpi"  = 144
        "mipmap-xxxhdpi" = 192
    }
    foreach ($kv in $densities.GetEnumerator()) {
        $baseDir = Join-Path $ProjectRoot ("android\app\src\main\res\" + $kv.Key)
        Save-ResizedPng -Img $img -Size $kv.Value -OutPath (Join-Path $baseDir "ic_launcher.png")
        Save-RoundPng   -Img $img -Size $kv.Value -OutPath (Join-Path $baseDir "ic_launcher_round.png")
    }
    Write-Host "Icons generated successfully."
}
finally {
    $img.Dispose()
}
