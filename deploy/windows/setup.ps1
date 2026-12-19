# NeoHome — configuration après installation sous Windows (lancé par l'installateur, en administrateur).
# Relançable sans risque : les réglages, les clés Z-Wave et les données existants sont gardés.
#
#   setup.ps1 -ZwavePort COM3        clé Z-Wave sur COM3 (vide : pas de clé pour l'instant)
#             -ZigbeePort COM4       clé Zigbee sur COM4 (Zigbee2MQTT ; vide : pas de clé pour l'instant)
#             -ZigbeeAdapter ember   type de clé Zigbee (ember, zstack, deconz…), si NeoHome ne le reconnaît pas
#             -Matter / -NoMatter    contrôleur Matter en marche ou coupé (sinon : réglage gardé)
#             -NoAssistant           sans l'assistant local (EmbeddingGemma)
#             -Port 8080             port de l'appli web
param(
  [string]$ZwavePort = "",
  [string]$ZigbeePort = "",
  [string]$ZigbeeAdapter = "",
  [switch]$Matter,
  [switch]$NoMatter,
  [switch]$NoAssistant,
  [int]$Port = 8080
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$base = $PSScriptRoot
$data = Join-Path $env:ProgramData "NeoHome"
$logs = Join-Path $data "logs"
New-Item -ItemType Directory -Force $data, $logs, "$data\data", "$data\zwave", "$data\zigbee", "$data\matter", "$data\models" | Out-Null
Start-Transcript -Path (Join-Path $logs "installation.log") -Append | Out-Null

function Write-Utf8([string]$path, [string]$text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false)) }
function Esc([string]$s) { [Security.SecurityElement]::Escape($s) }

function Remove-NeoService([string]$id) {
  $svcExe = Join-Path $base "services\$id\$id.exe"
  if ((Get-Service $id -ErrorAction SilentlyContinue) -and (Test-Path $svcExe)) {
    & $svcExe stop 2>$null | Out-Null
    & $svcExe uninstall 2>$null | Out-Null
    Write-Host "  service $id retiré"
  }
}

# Service Windows via WinSW : <id>.exe + <id>.xml dans services\<id>\
function Set-NeoService([string]$id, [string]$name, [string]$desc, [string]$exe, [string]$arguments, [string]$workdir, [hashtable]$envs) {
  $dir = Join-Path $base "services\$id"
  New-Item -ItemType Directory -Force $dir | Out-Null
  $svcExe = Join-Path $dir "$id.exe"
  if (Get-Service $id -ErrorAction SilentlyContinue) {
    & $svcExe stop 2>$null | Out-Null
    & $svcExe uninstall 2>$null | Out-Null
    Start-Sleep -Seconds 2
  }
  Copy-Item (Join-Path $base "winsw\WinSW.exe") $svcExe -Force
  $envXml = ($envs.GetEnumerator() | ForEach-Object { "  <env name=`"$($_.Key)`" value=`"$(Esc $_.Value)`"/>" }) -join "`r`n"
  Write-Utf8 (Join-Path $dir "$id.xml") @"
<service>
  <id>$id</id>
  <name>$(Esc $name)</name>
  <description>$(Esc $desc)</description>
  <executable>$(Esc $exe)</executable>
  <arguments>$(Esc $arguments)</arguments>
  <workingdirectory>$(Esc $workdir)</workingdirectory>
$envXml
  <startmode>Automatic</startmode>
  <delayedAutoStart>false</delayedAutoStart>
  <onfailure action="restart" delay="10 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>20 sec</stoptimeout>
  <logpath>$(Esc $logs)</logpath>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>
</service>
"@
  & $svcExe install | Out-Null
  & $svcExe start | Out-Null
  Write-Host "  service $id démarré"
}

Write-Host "NeoHome — configuration"

# 1. Réglages (gardés s'ils existent)
$envFile = Join-Path $data "neohome.env"
if (-not (Test-Path $envFile)) {
  Write-Utf8 $envFile @"
# Réglages NeoHome (modifiables ; puis redémarrer le service « NeoHome » dans Services)
AUTH_MODE=builtin
COMMANDS_ENABLED=true
WEATHER_ENABLED=true
LOG_LEVEL=info
# Invitations par e-mail (facultatif, réglable aussi dans Réglages) :
# SMTP_URL=smtps://utilisateur%40gmail.com:motdepasse@smtp.gmail.com:465
# MAIL_FROM=NeoHome <utilisateur@gmail.com>
# PUBLIC_URL=https://neohome.exemple.fr
"@
  Write-Host "  réglages créés"
}

# 2. Clé Z-Wave : pilote Z-Wave JS UI, clés de sécurité générées une fois pour toutes
$zwaveMode = "none"
if ($ZwavePort) {
  $zwaveMode = "direct"
  $keysFile = Join-Path $data "zwave-keys.env"
  if (-not (Test-Path $keysFile)) {
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $hex = { $b = New-Object byte[] 16; $rng.GetBytes($b); -join ($b | ForEach-Object { $_.ToString("X2") }) }
    Write-Utf8 $keysFile @"
# Clés de sécurité du réseau Z-Wave : à sauvegarder, sans elles les appareils seraient à ré-inclure.
KEY_S0_Legacy=$(& $hex)
KEY_S2_Unauthenticated=$(& $hex)
KEY_S2_Authenticated=$(& $hex)
KEY_S2_AccessControl=$(& $hex)
KEY_LR_S2_Authenticated=$(& $hex)
KEY_LR_S2_AccessControl=$(& $hex)
"@
    # Lisible par les administrateurs et le système seulement
    icacls $keysFile /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" | Out-Null
    Write-Host "  clés de sécurité Z-Wave générées"
  }
  $settings = Join-Path $data "zwave\settings.json"
  if (-not (Test-Path $settings)) {
    $s = Get-Content (Join-Path $base "zwave-settings.json") -Raw | ConvertFrom-Json
    $s.zwave.port = $ZwavePort
    $s.zwave.serverHost = "127.0.0.1"
    Write-Utf8 $settings ($s | ConvertTo-Json -Depth 10)
  } else {
    $s = Get-Content $settings -Raw | ConvertFrom-Json
    if ($s.zwave.port -ne $ZwavePort) { $s.zwave.port = $ZwavePort; Write-Utf8 $settings ($s | ConvertTo-Json -Depth 20) }
  }
  $zenv = @{ STORE_DIR = "$data\zwave"; HOST = "127.0.0.1"; PORT = "8091"; TZ = "Europe/Paris" }
  Get-Content $keysFile | Where-Object { $_ -match "^([A-Z0-9_]+)=(.+)$" } | ForEach-Object { $zenv[$Matches[1]] = $Matches[2] }
  $zexe = Get-ChildItem (Join-Path $base "zwave-js-ui") -Filter zwave-js-ui.exe -Recurse | Select-Object -First 1
  Set-NeoService "NeoHome-ZWave" "NeoHome — clé Z-Wave" "Pilote de la clé Z-Wave (Z-Wave JS UI) sur $ZwavePort" $zexe.FullName "" $zexe.DirectoryName $zenv
} elseif (Get-Service "NeoHome-ZWave" -ErrorAction SilentlyContinue) {
  Write-Host "  pas de clé Z-Wave choisie : le pilote existant est gardé"
  $zwaveMode = "direct"
}

$node = Join-Path $base "node\node.exe"

# 3. Clé Zigbee : Zigbee2MQTT, qui publie sur le serveur MQTT local (127.0.0.1:1883)
$zigbeeUrl = ""
$zbConf = Join-Path $data "zigbee\configuration.yaml"
if ($ZigbeePort -and $ZigbeePort -eq $ZwavePort) { throw "La même prise ($ZigbeePort) ne peut pas servir à Z-Wave et à Zigbee" }
if ($ZigbeePort) {
  # Type de clé, d'après son nom dans Windows. Inconnu : Zigbee2MQTT le reconnaît lui-même au démarrage.
  if (-not $ZigbeeAdapter) {
    $dev = Get-CimInstance Win32_PnPEntity -Filter "Name LIKE '%($ZigbeePort)%'" -ErrorAction SilentlyContinue | Select-Object -First 1
    $id = ("$($dev.Name) $($dev.PNPDeviceID)").ToUpper()
    if ($id -match "CONBEE|RASPBEE|DRESDEN|VID_1CF1") { $ZigbeeAdapter = "deconz" }
    elseif ($id -match "VID_1A86|MG24|MG21|DONGLE-E|SKYCONNECT|ZBT-1") { $ZigbeeAdapter = "ember" }
    elseif ($id -match "CC2652|CC1352|ZSTACK|DONGLE PLUS") { $ZigbeeAdapter = "zstack" }
    Write-Host "  clé Zigbee : $($dev.Name) → $(if ($ZigbeeAdapter) { $ZigbeeAdapter } else { 'type reconnu par Zigbee2MQTT' })"
  }
  if (-not (Test-Path $zbConf)) {
    $adapterLine = if ($ZigbeeAdapter) { "`n  adapter: $ZigbeeAdapter" } else { "" }
    Write-Utf8 $zbConf @"
# Zigbee2MQTT de NeoHome (réglé par l'installateur).
# Les clés du réseau (network_key, pan_id, ext_pan_id) sont tirées au premier démarrage
# et écrites ici : ce fichier est à sauvegarder, sans lui les appareils seraient à réappairer.
version: 4
mqtt:
  base_topic: zigbee2mqtt
  server: mqtt://127.0.0.1:1883
serial:
  port: $ZigbeePort$adapterLine
frontend:
  enabled: false
advanced:
  network_key: GENERATE
  pan_id: GENERATE
  ext_pan_id: GENERATE
  # Canal 25 : à l'écart du Wi-Fi 2,4 GHz (canaux 1, 6 et 11).
  channel: 25
  log_output:
    - console
  log_level: info
"@
    # Contient la clé du réseau Zigbee : administrateurs et système seulement
    icacls $zbConf /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" | Out-Null
    Write-Host "  Zigbee2MQTT réglé"
  } else {
    $c = [IO.File]::ReadAllText($zbConf)
    $c = [regex]::Replace($c, "(?m)^  port: .*$", "  port: $ZigbeePort")
    if ($ZigbeeAdapter) {
      if ($c -match "(?m)^  adapter: ") { $c = [regex]::Replace($c, "(?m)^  adapter: .*$", "  adapter: $ZigbeeAdapter") }
      else { $c = [regex]::Replace($c, "(?m)^(  port: .*)$", "`$1`n  adapter: $ZigbeeAdapter") }
    }
    Write-Utf8 $zbConf $c
  }
}
if (Test-Path $zbConf) {
  Set-NeoService "NeoHome-MQTT" "NeoHome — serveur MQTT" "Serveur MQTT local (127.0.0.1:1883) entre la clé Zigbee et NeoHome" `
    $node "broker.mjs" (Join-Path $base "mqtt") @{ MQTT_HOST = "127.0.0.1"; MQTT_PORT = "1883" }
  Set-NeoService "NeoHome-Zigbee" "NeoHome — clé Zigbee" "Pilote de la clé Zigbee (Zigbee2MQTT)" `
    $node "`"$(Join-Path $base 'zigbee\node_modules\zigbee2mqtt\index.js')`"" (Join-Path $data "zigbee") `
    @{ ZIGBEE2MQTT_DATA = (Join-Path $data "zigbee"); NODE_ENV = "production" }
  $zigbeeUrl = "mqtt://127.0.0.1:1883"
}

# 4. Contrôleur Matter (matter-server) : en marche avec -Matter, coupé avec -NoMatter, sinon réglage gardé.
$matterUrl = ""
$matterOn = Join-Path $data "matter\enabled"
if ($NoMatter) {
  Remove-Item $matterOn -ErrorAction SilentlyContinue
  Remove-NeoService "NeoHome-Matter"
} elseif ($Matter) {
  Write-Utf8 $matterOn "Contrôleur Matter en marche (réglé par l'installateur)`r`n"
}
if (Test-Path $matterOn) {
  # Ses clés et ses appareils sont dans ProgramData\NeoHome\matter : à sauvegarder.
  Set-NeoService "NeoHome-Matter" "NeoHome — contrôleur Matter" "Contrôleur Matter (matter-server, projet matter.js) : appareils Matter en Wi-Fi et en Thread" `
    $node "`"$(Join-Path $base 'matter\node_modules\matter-server\dist\esm\bin.js')`" --storage-path `"$(Join-Path $data 'matter')`" --listen-address 127.0.0.1 --port 5580" `
    (Join-Path $data "matter") @{ NODE_ENV = "production" }
  # Matter : messages des appareils (UDP 5540) et découverte sur le réseau (mDNS, UDP 5353), réseaux privés seulement
  if (-not (Get-NetFirewallRule -Name "NeoHome-Matter" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name "NeoHome-Matter" -DisplayName "NeoHome (Matter)" -Direction Inbound -Protocol UDP -LocalPort 5540, 5353 -Program $node -Action Allow -Profile Private, Domain | Out-Null
  }
  $matterUrl = "ws://127.0.0.1:5580/ws"
}

# 5. Assistant local (EmbeddingGemma ~330 Mo, téléchargé au premier démarrage ; il faut 2 Go de mémoire)
$embedUrl = ""
$mem = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
if (-not $NoAssistant -and $mem -ge 2GB) {
  $llama = Get-ChildItem (Join-Path $base "llama") -Filter llama-server.exe -Recurse | Select-Object -First 1
  Set-NeoService "NeoHome-Assistant" "NeoHome — assistant" "Compréhension locale de l'assistant (EmbeddingGemma, Google, conditions Gemma : https://ai.google.dev/gemma/terms)" `
    $llama.FullName "-hf ggml-org/embeddinggemma-300m-qat-q8_0-GGUF --embeddings --host 127.0.0.1 --port 8092 --ctx-size 8192 --parallel 4" $llama.DirectoryName `
    @{ LLAMA_CACHE = "$data\models" }
  $embedUrl = "http://127.0.0.1:8092"
}

# 6. NeoHome
$neo = @{
  HTTP_HOST = "0.0.0.0"
  HTTP_PORT = "$Port"
  DB_PATH = "$data\data\neohome.db"
  # Registre de la maison : absent à l'installation, donc une maison vide (« Ma maison ») à remplir depuis l'appli.
  DEVICES_FILE = "$data\devices.yaml"
  ZWAVE_MODE = $zwaveMode
  ZWAVE_WS_URL = "ws://127.0.0.1:3000"
  NODE_ENV = "production"
}
if ($embedUrl) { $neo.EMBED_URL = $embedUrl }
if ($zigbeeUrl) { $neo.ZIGBEE_MQTT_URL = $zigbeeUrl }
if ($matterUrl) { $neo.MATTER_URL = $matterUrl }
Set-NeoService "NeoHome" "NeoHome" "Domotique NeoHome : appli web sur le port $Port, automatismes, chauffage" `
  $node "--env-file=`"$envFile`" dist\index.js" (Join-Path $base "app") $neo

# 7. Pare-feu : l'appli web joignable depuis le réseau de la maison (réseaux privés)
if (-not (Get-NetFirewallRule -Name "NeoHome-Web" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name "NeoHome-Web" -DisplayName "NeoHome (appli web)" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Private, Domain | Out-Null
}

# 8. NeoHome répond ?
$ok = $false
foreach ($i in 1..60) {
  try { if ((Invoke-WebRequest -Uri "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) { $ok = $true; break } } catch {}
  Start-Sleep -Seconds 2
}
if ($ok) { Write-Host "NeoHome tourne : http://localhost:$Port" } else { Write-Host "NeoHome ne répond pas encore : voir $logs" }
Stop-Transcript | Out-Null
if (-not $ok) { exit 1 }
