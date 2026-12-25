# Simpliy Slicing bauen. Windows und Linux (ueber WSL) auf diesem PC, macOS ueber das private Repository.
# Ergebnisse liegen danach im Ordner dist\.
param([ValidateSet('', 'windows', 'linux', 'beide', 'mac')][string]$Ziel = '', [string]$Distro = 'SimpliyBuild')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
Set-Location $root

function Copy-Result($source, $name, $patterns) {
  $target = Join-Path $dist $name
  New-Item -ItemType Directory -Force $target | Out-Null
  $files = Get-ChildItem -Path $source -Recurse -File -Include $patterns -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending
  if (-not $files) { throw "Keine Pakete unter $source gefunden." }
  $version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
  # Nur Pakete der aktuellen Version; aeltere Laeufe liegen noch daneben.
  $files | Where-Object { $_.Name -like "*$version*" } | ForEach-Object { Copy-Item $_.FullName $target -Force; Write-Host "  $name\$($_.Name)" }
}

function Build-Windows {
  Write-Host "`n=== Windows ===" -ForegroundColor Cyan
  if (-not (Test-Path 'node_modules\@tauri-apps\cli')) { npm ci; if ($LASTEXITCODE) { throw 'npm ci fehlgeschlagen.' } }
  npm run build
  if ($LASTEXITCODE) { throw 'Windows-Build fehlgeschlagen.' }
  Copy-Result (Join-Path $root 'src-tauri\target\release\bundle') 'windows' @('*.exe', '*.msi')
}

function Build-Linux {
  Write-Host "`n=== Linux (WSL: $Distro) ===" -ForegroundColor Cyan
  $drive = $root.Substring(0, 1).ToLower()
  $linuxRoot = "/mnt/$drive" + $root.Substring(2).Replace('\', '/')
  # Das Skript geht ueber die Eingabe hinein, ohne Windows-Zeilenenden.
  $script = (Get-Content (Join-Path $PSScriptRoot 'build-linux-wsl.sh') -Raw) -replace "`r", ''
  # PowerShell haengt beim Weiterleiten CRLF an: die Schlusszeile ist deshalb ein Kommentar.
  ($script + "`n#") | wsl -d $Distro -- bash -s -- "$linuxRoot"
  if ($LASTEXITCODE) { throw 'Linux-Build fehlgeschlagen.' }
  Get-ChildItem (Join-Path $dist 'linux') -File | ForEach-Object { Write-Host "  linux\$($_.Name)" }
}

function Build-Mac {
  Write-Host "`n=== macOS (privates Repository) ===" -ForegroundColor Cyan
  $repo = 'Michaelrossm/Simpliy-Slicing-Source'
  $visibility = gh repo view $repo --json visibility --jq .visibility
  if ($visibility -ne 'PRIVATE') { throw "$repo ist nicht privat. Abbruch, damit nichts veroeffentlicht wird." }
  if (@(git status --porcelain).Count) { Write-Host 'Nicht committete Aenderungen werden nicht mitgebaut.' -ForegroundColor Yellow }
  if ((Read-Host "Den letzten Commit nach $repo (Zweig mac-test) pushen und bauen? (j/n)") -ne 'j') { return }
  # Anmeldung ueber gh, sonst wartet Git auf ein Anmeldefenster.
  git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push --force source HEAD:refs/heads/mac-test
  if ($LASTEXITCODE) { throw 'Push fehlgeschlagen.' }
  $commit = git rev-parse HEAD
  $run = ''
  foreach ($try in 1..20) {
    Start-Sleep -Seconds 6
    $run = gh run list --repo $repo --commit $commit --limit 1 --json databaseId --jq '.[0].databaseId'
    if ($run) { break }
  }
  if (-not $run) { throw 'Kein Lauf gestartet. Sind Actions im privaten Repository eingeschaltet?' }
  gh run watch $run --repo $repo --exit-status
  if ($LASTEXITCODE) { throw "Mac-Bau fehlgeschlagen. Protokoll: gh run view $run --repo $repo --log-failed" }
  $target = Join-Path $dist "macos-$run"
  gh run download $run --repo $repo --dir $target
  Write-Host "Ergebnis: $target"
}

while ($true) {
  $choice = $Ziel
  if (-not $choice) {
    Write-Host "`nSimpliy Slicing bauen"
    Write-Host '  1  Windows (auf diesem PC)'
    Write-Host '  2  Linux (auf diesem PC, ueber WSL)'
    Write-Host '  3  Windows und Linux'
    Write-Host '  4  macOS (nur ueber das private Repository)'
    Write-Host '  0  Ende'
    $choice = @{ '1' = 'windows'; '2' = 'linux'; '3' = 'beide'; '4' = 'mac'; '0' = 'ende' }[(Read-Host 'Auswahl')]
  }
  if ($choice -eq 'ende') { break }
  try {
    switch ($choice) {
      'windows' { Build-Windows }
      'linux' { Build-Linux }
      'beide' { Build-Windows; Build-Linux }
      'mac' { Build-Mac }
      default { Write-Host 'Bitte 0 bis 4 eingeben.' }
    }
  } catch { Write-Host $_.Exception.Message -ForegroundColor Red }
  if ($Ziel) { break }
}
