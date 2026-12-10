<#
ClaudyBot — installation Windows (sans droits administrateur, sans redémarrage, ne tue aucun processus).
Raccourci vers remote\install-remote.ps1 ; tous les paramètres sont transmis :
  .\scripts\install.ps1 -Name MonPC -Serve
  .\scripts\install.ps1 -Name MonPC -BindTailscale -TrustNodes autre-pc -Peers "AutrePC=http://100.x.y.z:8791"
  .\scripts\install.ps1 -Uninstall
#>
& (Join-Path $PSScriptRoot "..\remote\install-remote.ps1") @args
