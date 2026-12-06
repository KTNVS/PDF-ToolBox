# Dev harness: powershell -File scripts/office-render.ps1 outDir file.docx file.pptx ...
# Renders DOCX with Word and PPTX with PowerPoint to outDir/<name>.pdf through COM. Needs Office
# installed (an unlicensed copy works: viewing and exporting are allowed). Office processes this
# script starts are stopped at the end, even if a file hangs or fails.
param([Parameter(Mandatory)][string]$OutDir, [Parameter(Mandatory, ValueFromRemainingArguments)][string[]]$Files)
$ErrorActionPreference = "Stop"
$before = @(Get-Process WINWORD, POWERPNT -ErrorAction SilentlyContinue | ForEach-Object Id)
$word = $null
$ppt = $null
try {
  foreach ($f in $Files) {
    $path = (Resolve-Path $f).Path
    $out = Join-Path (Resolve-Path $OutDir).Path ([IO.Path]::GetFileNameWithoutExtension($path) + ".pdf")
    try {
      if ($path -match "\.docx$") {
        if (-not $word) { $word = New-Object -ComObject Word.Application; $word.Visible = $false; $word.DisplayAlerts = 0 }
        $doc = $word.Documents.Open($path, $false, $true)
        $doc.ExportAsFixedFormat($out, 17)
        $doc.Close(0)
      } elseif ($path -match "\.pptx$") {
        if (-not $ppt) { $ppt = New-Object -ComObject PowerPoint.Application }
        $pres = $ppt.Presentations.Open($path, -1, 0, 0)
        $pres.SaveAs($out, 32)
        $pres.Close()
      }
    } catch {
      Write-Output "!! $([IO.Path]::GetFileName($path)): $($_.Exception.Message)"
    }
  }
} finally {
  if ($word) { try { $word.Quit() } catch {} }
  if ($ppt) { try { $ppt.Quit() } catch {} }
  # Give Office a few seconds to exit on its own (it can outlive Quit, or start late), then stop
  # whatever this script started that's still running.
  $mine = { Get-Process WINWORD, POWERPNT -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } }
  for ($i = 0; $i -lt 10 -and @(& $mine).Count -gt 0; $i++) { Start-Sleep -Milliseconds 500 }
  Start-Sleep -Milliseconds 500
  & $mine | Stop-Process -Force
}
