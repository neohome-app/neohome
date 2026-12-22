# NeoHome — fabrique l'installateur Windows (NeoHome-Setup.exe), en CI (GitHub Actions, windows-latest).
#
# À lancer depuis la racine du dépôt, après :  npm ci ; npm run build ; (cd web ; npm ci ; npm run build) ; npm prune --omit=dev
# Rassemble dans deploy\windows\stage :
#   app\              le serveur NeoHome (dist, node_modules de production, web\dist, catalog, public)
#   node\node.exe     Node.js (même version que la CI, pour les modules natifs comme better-sqlite3)
#   zwave-js-ui\      pilote de la clé Z-Wave (version Windows officielle de Z-Wave JS UI)
#   zigbee\           pilote de la clé Zigbee (Zigbee2MQTT, même version que le paquet Debian)
#   mqtt\             serveur MQTT local pour Zigbee2MQTT (aedes ; mosquitto sous Linux)
#   matter\           contrôleur Matter (matter-server, projet matter.js, même version que le paquet Debian)
#   llama\            llama.cpp (llama-server.exe) pour l'assistant local (EmbeddingGemma)
#   platform-tools\   adb de Google, pour installer l'appli sur une box Android TV
#   winsw\WinSW.exe   lance NeoHome et ses compagnons comme des services Windows
# puis compile neohome.iss avec Inno Setup.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$stage = Join-Path $PSScriptRoot "stage"
$cache = Join-Path $PSScriptRoot "cache"
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $stage, $cache | Out-Null

function Get-Asset([string]$repo, [string]$pattern, [string]$tag = "") {
  # Fichier d'une version GitHub (la dernière, ou $tag) dont le nom correspond au motif.
  $url = if ($tag) { "https://api.github.com/repos/$repo/releases/tags/$tag" } else { "https://api.github.com/repos/$repo/releases/latest" }
  $headers = @{ "User-Agent" = "neohome-build" }
  if ($env:GITHUB_TOKEN) { $headers.Authorization = "Bearer $env:GITHUB_TOKEN" }
  $rels = @(Invoke-RestMethod -Uri $url -Headers $headers)
  # Si la dernière version n'a pas le fichier (versions annexes), on remonte les versions récentes
  if (-not $tag) { $rels += @(Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases?per_page=30" -Headers $headers) }
  $rels = @($rels | ForEach-Object { $_ })
  $a = $null; $rel = $null
  foreach ($r in $rels) {
    foreach ($p in $pattern.Split("|")) { if (-not $a) { $a = $r.assets | Where-Object { $_.name -match $p } | Select-Object -First 1; $rel = $r } }
    if ($a) { break }
  }
  if (-not $a) {
    Write-Host ($rels[0].assets.name -join "`n")
    throw "Aucun fichier '$pattern' dans $repo"
  }
  $out = Join-Path $cache $a.name
  if (-not (Test-Path $out)) { Invoke-WebRequest -Uri $a.browser_download_url -OutFile $out -Headers @{ "User-Agent" = "neohome-build" } }
  Write-Host "  $repo $($rel.tag_name) : $($a.name)"
  return $out
}
function Expand-To([string]$zip, [string]$dest) {
  $tmp = Join-Path $cache ("x-" + [IO.Path]::GetFileNameWithoutExtension($zip))
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Expand-Archive -Path $zip -DestinationPath $tmp
  # Si l'archive contient un seul dossier, on prend son contenu
  $items = @(Get-ChildItem $tmp)
  $src = if ($items.Count -eq 1 -and $items[0].PSIsContainer) { $items[0].FullName } else { $tmp }
  New-Item -ItemType Directory -Force $dest | Out-Null
  Copy-Item "$src\*" $dest -Recurse -Force
}

Write-Host "NeoHome : serveur et appli web"
$app = Join-Path $stage "app"
New-Item -ItemType Directory -Force $app | Out-Null
# Pas le dossier config\ du dépôt : c'est le registre d'une maison précise. Une installation neuve part d'une maison vide.
foreach ($d in "dist", "node_modules", "catalog", "public") { Copy-Item (Join-Path $root $d) (Join-Path $app $d) -Recurse }
New-Item -ItemType Directory -Force "$app\web" | Out-Null
Copy-Item "$root\web\dist" "$app\web\dist" -Recurse
Copy-Item "$root\package.json" $app
# Les connexions fournies d'office (client Google Drive, clé Dropbox), si la fabrication les a reçues : scripts\connexions.mjs
if (Test-Path "$root\connexions.json") { Copy-Item "$root\connexions.json" $app }
# Appli Android TV embarquée (servie sur /downloads/neohome-tv.apk), si la CI l'a récupérée
foreach ($apk in "neohome-tv-app.apk", "neohome-tv.apk") {
  if (-not (Test-Path "$root\downloads\$apk")) { continue }
  New-Item -ItemType Directory -Force "$app\web\dist\downloads" | Out-Null
  Copy-Item "$root\downloads\$apk" "$app\web\dist\downloads\"
}

Write-Host "Node.js"
$nodeVer = (node -v).Trim()
New-Item -ItemType Directory -Force "$stage\node" | Out-Null
Invoke-WebRequest -Uri "https://nodejs.org/dist/$nodeVer/win-x64/node.exe" -OutFile "$stage\node\node.exe"
Write-Host "  node $nodeVer"

Write-Host "Z-Wave JS UI"
Expand-To (Get-Asset "zwave-js/zwave-js-ui" "win.*\.zip$") "$stage\zwave-js-ui"
$zexe = Get-ChildItem "$stage\zwave-js-ui" -Filter *.exe -Recurse | Select-Object -First 1
if (-not $zexe) { throw "Exécutable Z-Wave JS UI introuvable" }
if ($zexe.Name -ne "zwave-js-ui.exe") { Move-Item $zexe.FullName (Join-Path $zexe.DirectoryName "zwave-js-ui.exe") }

# Modules Node.js d'un pilote : versions figées par le package-lock, seulement ce qui tourne sous Windows x64.
function Install-NodeDir([string]$from, [string]$dest) {
  New-Item -ItemType Directory -Force $dest | Out-Null
  Copy-Item "$from\*" $dest -Recurse -Force
  Push-Location $dest
  try {
    npm ci --omit=dev --ignore-scripts --os=win32 --cpu=x64 --no-audit --no-fund --loglevel=error
    if ($LASTEXITCODE -ne 0) { throw "npm ci a échoué dans $dest" }
  } finally { Pop-Location }
  # Modules natifs précompilés (port série, Bluetooth, USB) : seulement ceux de Windows x64
  Get-ChildItem "$dest\node_modules" -Directory -Recurse -Filter prebuilds -ErrorAction SilentlyContinue | ForEach-Object {
    Get-ChildItem $_.FullName -Directory | Where-Object { $_.Name -ne "win32-x64" } | Remove-Item -Recurse -Force
  }
  # Cartes de débogage et déclarations TypeScript : inutiles à l'exécution
  Get-ChildItem "$dest\node_modules" -File -Recurse -Include *.map, *.d.ts, *.d.mts, *.d.cts | Remove-Item -Force
}

Write-Host "Zigbee2MQTT (clé Zigbee)"
Install-NodeDir "$root\deploy\debian\zigbee" "$stage\zigbee"
# Interfaces web de Zigbee2MQTT : NeoHome a la sienne, elles restent coupées.
Remove-Item "$stage\zigbee\node_modules\zigbee2mqtt-frontend", "$stage\zigbee\node_modules\zigbee2mqtt-windfront" -Recurse -Force -ErrorAction SilentlyContinue
if (-not (Test-Path "$stage\zigbee\node_modules\zigbee2mqtt\dist\.hash")) { throw "Zigbee2MQTT sans dist\ : il voudrait se recompiler sur la machine" }
if (-not (Get-ChildItem "$stage\zigbee\node_modules\@serialport\bindings-cpp\prebuilds\win32-x64" -Filter *.node -Recurse)) { throw "Port série : pas de module pour Windows x64" }

Write-Host "Serveur MQTT local (pour Zigbee2MQTT)"
Install-NodeDir "$PSScriptRoot\mqtt" "$stage\mqtt"

Write-Host "Contrôleur Matter (matter-server)"
Install-NodeDir "$root\deploy\debian\matter" "$stage\matter"
Get-ChildItem "$stage\matter\node_modules\@matter", "$stage\matter\node_modules\@matter-server" -Directory -ErrorAction SilentlyContinue |
  ForEach-Object { Remove-Item (Join-Path $_.FullName "src") -Recurse -Force -ErrorAction SilentlyContinue }
if (-not (Test-Path "$stage\matter\node_modules\matter-server\dist\esm\bin.js")) { throw "matter-server sans dist\esm\bin.js" }

Write-Host "llama.cpp (assistant local)"
# Seulement l'archive du programme pour processeur (« llama-…-bin-win-cpu-x64.zip »). Les motifs larges d'avant
# attrapaient aussi « cudart-llama-bin-win-cuda-…-x64.zip » (les seules bibliothèques CUDA, sans llama-server.exe)
# quand la dernière version était encore en cours de publication (16/12). Sans archive dans la dernière version,
# Get-Asset remonte aux précédentes.
Expand-To (Get-Asset "ggml-org/llama.cpp" "^llama-.*-bin-win-cpu-x64\.zip$|^llama-.*-bin-win-avx2-x64\.zip$") "$stage\llama"
if (-not (Get-ChildItem "$stage\llama" -Filter llama-server.exe -Recurse)) { throw "llama-server.exe introuvable" }

Write-Host "adb (box Android TV)"
$pt = Join-Path $cache "platform-tools.zip"
Invoke-WebRequest -Uri "https://dl.google.com/android/repository/platform-tools-latest-windows.zip" -OutFile $pt
Expand-To $pt "$stage\platform-tools"

Write-Host "WinSW (services Windows)"
New-Item -ItemType Directory -Force "$stage\winsw" | Out-Null
Copy-Item (Get-Asset "winsw/winsw" "^WinSW-x64\.exe$" "v2.12.0") "$stage\winsw\WinSW.exe"

Write-Host "Scripts"
Copy-Item "$PSScriptRoot\setup.ps1", "$PSScriptRoot\tv.ps1", "$PSScriptRoot\uninstall.ps1" $stage
Copy-Item "$root\deploy\zwave-settings.json" "$stage\zwave-settings.json"

Write-Host "Installateur (Inno Setup)"
$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
  choco install innosetup -y --no-progress | Out-Null
  $iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
}
$version = (Get-Content "$root\package.json" -Raw | ConvertFrom-Json).version
if ($env:GITHUB_RUN_NUMBER) { $version = "$version.$env:GITHUB_RUN_NUMBER" }
& $iscc "/DAppVersion=$version" "/DStage=$stage" "/O$PSScriptRoot\out" "$PSScriptRoot\neohome.iss"
if ($LASTEXITCODE -ne 0) { throw "Inno Setup a échoué" }
Get-ChildItem "$PSScriptRoot\out"
