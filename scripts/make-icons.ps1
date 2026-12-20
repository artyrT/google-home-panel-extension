Add-Type -AssemblyName System.Drawing

function New-RoundedRect([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = [single]($r * 2)
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc([single]($x + $w - $d), $y, $d, $d, 270, 90)
  $p.AddArc([single]($x + $w - $d), [single]($y + $h - $d), $d, $d, 0, 90)
  $p.AddArc($x, [single]($y + $h - $d), $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

$outDir = Join-Path $PSScriptRoot '..\icons'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

foreach ($size in 16, 32, 48, 128) {
  $s = $size / 128.0
  $bmp = New-Object System.Drawing.Bitmap($size, $size)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  $bg = New-RoundedRect 0 0 $size $size ([single](30 * $s))
  $rect = New-Object System.Drawing.RectangleF(0, 0, $size, $size)
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    $rect,
    [System.Drawing.Color]::FromArgb(255, 0x6A, 0x52, 0xA8),
    [System.Drawing.Color]::FromArgb(255, 0x4A, 0x33, 0x86),
    45
  )
  $g.FillPath($grad, $bg)

  # soft tonal glow in the corner, clipped to the rounded square
  $g.SetClip($bg)
  $glow = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(52, 0xEA, 0xDD, 0xFF))
  $g.FillEllipse($glow, [single](64 * $s), [single](-30 * $s), [single](96 * $s), [single](96 * $s))
  $g.ResetClip()

  $white = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)

  # roof chevron
  $roof = @(
    (New-Object System.Drawing.PointF([single](64 * $s), [single](22 * $s))),
    (New-Object System.Drawing.PointF([single](110 * $s), [single](60 * $s))),
    (New-Object System.Drawing.PointF([single](99 * $s), [single](73 * $s))),
    (New-Object System.Drawing.PointF([single](64 * $s), [single](44 * $s))),
    (New-Object System.Drawing.PointF([single](29 * $s), [single](73 * $s))),
    (New-Object System.Drawing.PointF([single](18 * $s), [single](60 * $s)))
  )
  $g.FillPolygon($white, $roof)

  # body
  $body = New-RoundedRect ([single](34 * $s)) ([single](56 * $s)) ([single](60 * $s)) ([single](50 * $s)) ([single](9 * $s))
  $g.FillPath($white, $body)

  # door (cut-out look)
  $doorBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 0x4E, 0x38, 0x8C))
  $door = New-RoundedRect ([single](53 * $s)) ([single](74 * $s)) ([single](22 * $s)) ([single](32 * $s)) ([single](7 * $s))
  $g.FillPath($doorBrush, $door)

  $out = Join-Path $outDir "icon$size.png"
  $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  Write-Output "wrote $out"
}
