# NeoHome — avant la désinstallation : arrête et retire les services Windows et la règle du pare-feu.
# Les données (C:\ProgramData\NeoHome : maison, historique, clés Z-Wave et Zigbee, Matter, sauvegardes) sont gardées.
$ErrorActionPreference = "Continue"
foreach ($id in "NeoHome", "NeoHome-Assistant", "NeoHome-ZWave", "NeoHome-Zigbee", "NeoHome-MQTT", "NeoHome-Matter") {
  $exe = Join-Path $PSScriptRoot "services\$id\$id.exe"
  if (Test-Path $exe) {
    & $exe stop | Out-Null
    & $exe uninstall | Out-Null
  }
}
Remove-NetFirewallRule -Name "NeoHome-Web" -ErrorAction SilentlyContinue
Remove-NetFirewallRule -Name "NeoHome-Matter" -ErrorAction SilentlyContinue
