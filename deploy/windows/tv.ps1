# NeoHome — installe l'appli NeoHome sur une box Android TV du réseau, depuis le PC où tourne NeoHome.
# Lancé par l'installateur si « Appli box Android TV » est cochée ; relançable depuis le menu Démarrer.
#
#   tv.ps1                  cherche la box tout seul
#   tv.ps1 -Box 192.168.1.31
#
# Une seule chose à faire sur la box, une fois : activer le « débogage » dans les options pour les développeurs.
param([string]$Box = "", [int]$Port = 8080)
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
$Host.UI.RawUI.WindowTitle = "NeoHome — appli Android TV"
$pkg = "fr.neovation.neohome.tv.app"  # forme « appli » : l'écran d'accueil de la box ne change pas
$adb = Join-Path $PSScriptRoot "platform-tools\adb.exe"
$ip = (Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq "Up" } | Select-Object -First 1).IPv4Address.IPAddress
$url = "http://$($ip):$Port"

function Ok($t) { Write-Host "  ✓ $t" -ForegroundColor Green }
function Info($t) { Write-Host "  · $t" }
function Fallback($why) {
  Write-Host ""
  Write-Host "  ! $why" -ForegroundColor Yellow
  Info "Autre façon, sans réglage sur la box : installe l'appli « Downloader » depuis le Play Store de la box,"
  Info "puis tape cette adresse dans Downloader :"
  Write-Host ""
  Write-Host "      $url/downloads/neohome-tv-app.apk" -ForegroundColor White
  Write-Host ""
  Info "Au premier lancement, l'appli demande l'adresse de NeoHome : $url"
  Read-Host "Entrée pour fermer"
  exit 0
}

Write-Host "NeoHome — appli Android TV" -ForegroundColor White

# 1. L'appli, servie par NeoHome lui-même
$apk = Join-Path $env:TEMP "neohome-tv-app.apk"
try { Invoke-WebRequest -Uri "http://127.0.0.1:$Port/downloads/neohome-tv-app.apk" -OutFile $apk -UseBasicParsing -ErrorAction Stop } catch { Fallback "L'appli TV n'est pas disponible sur ce NeoHome." }
Ok "Appli TV prête"

# 2. Trouver la box (port 5555 ouvert sur le réseau de la maison)
if (-not $Box -and $ip) {
  $net = $ip.Substring(0, $ip.LastIndexOf("."))
  Info "Recherche des box Android TV sur $net.0/24…"
  $tasks = foreach ($i in 1..254) {
    $c = New-Object Net.Sockets.TcpClient
    [pscustomobject]@{ Ip = "$net.$i"; Client = $c; Task = $c.ConnectAsync("$net.$i", 5555) }
  }
  Start-Sleep -Milliseconds 1500
  $found = @($tasks | Where-Object { $_.Task.IsCompleted -and -not $_.Task.IsFaulted -and $_.Client.Connected } | ForEach-Object { $_.Ip })
  $tasks | ForEach-Object { $_.Client.Dispose() }
  if ($found.Count -eq 1) { $Box = $found[0] }
  elseif ($found.Count -gt 1) {
    Info "Plusieurs box trouvées :"
    for ($k = 0; $k -lt $found.Count; $k++) { Write-Host "      $($k + 1)) $($found[$k])" }
    $n = Read-Host "  ? Laquelle ? [1]"
    if (-not $n) { $n = 1 }
    $Box = $found[[int]$n - 1]
  }
}
if (-not $Box) {
  Write-Host ""
  Write-Host "  ! Aucune box ne répond. Sur la box, une seule fois :" -ForegroundColor Yellow
  Info "Paramètres → Préférences de l'appareil → À propos → appuie 7 fois sur « Build »"
  Info "puis Paramètres → Préférences de l'appareil → Options pour les développeurs → « Débogage USB » (ou réseau) : activé."
  $Box = Read-Host "  ? Adresse de la box (Paramètres → Réseau), ou Entrée pour passer"
  if (-not $Box) { Fallback "Appli TV non installée." }
}
$Box = $Box -replace ":5555$", ""
Ok "Box : $Box"

# 3. Connexion (la box demande d'autoriser ce PC la première fois)
& $adb disconnect "$($Box):5555" 2>$null | Out-Null
& $adb connect "$($Box):5555" 2>$null | Out-Null
$state = ""
for ($k = 1; $k -le 45; $k++) {
  $state = (& $adb -s "$($Box):5555" get-state 2>$null) -join ""
  if ($state -eq "device") { break }
  if ($k -eq 2) { Info "Sur la télé, accepte « Autoriser le débogage » (coche « Toujours autoriser »)…" }
  Start-Sleep -Seconds 2
  if ($k % 5 -eq 0) { & $adb connect "$($Box):5555" 2>$null | Out-Null }
}
if ($state -ne "device") { Fallback "La box $Box n'a pas accepté la connexion." }
Ok "Box connectée"

# 4. Installation, micro autorisé, adresse de NeoHome préremplie
& $adb -s "$($Box):5555" install -r $apk | Out-Null
if ($LASTEXITCODE -ne 0) { Fallback "L'installation sur la box a échoué." }
& $adb -s "$($Box):5555" shell pm grant $pkg android.permission.RECORD_AUDIO 2>$null | Out-Null
& $adb -s "$($Box):5555" shell am start -n "$pkg/fr.neovation.neohome.tv.MainActivity" --es address $url 2>$null | Out-Null
& $adb disconnect "$($Box):5555" 2>$null | Out-Null
& $adb kill-server 2>$null | Out-Null
Remove-Item $apk -ErrorAction SilentlyContinue
Ok "Appli NeoHome installée sur la box et ouverte"
Info "Connecte-toi sur la télé avec ton compte NeoHome (ou un lien de tablette : Réglages → Personnes)."
Read-Host "Entrée pour fermer"
