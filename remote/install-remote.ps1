<#
ClaudyBot Remote — installation utilisateur (sans droits admin, sans UAC, sans redémarrage, ne tue rien).
  .\install-remote.ps1                       # installe/actualise dans la racine ClaudyBot si elle existe, sinon %LOCALAPPDATA%\ClaudyBotRemote
  .\install-remote.ps1 -Root D:\ClaudyBot -Port 8791 -Peers "PC2=https://pc2.exemple.ts.net"
  .\install-remote.ps1 -Serve                # `tailscale serve` en TCP simple (port $ServePort, sans certificat, jamais funnel) + PROXY protocol
  .\install-remote.ps1 -BindTailscale -TrustNodes pc-principal   # écoute aussi l'IP Tailscale ; PC pair reconnu par son nœud
  .\install-remote.ps1 -Uninstall            # retire le démarrage auto + tailscale serve (fichiers conservés)
Journal : <root>\state\remote-install.log ; manifeste de retour arrière : <root>\state\remote-install.json
Dépendances (OK de Monsieur) : Python 3.10+ (présent), module keyring (pip --user), Node (optionnel, notifications push),
Claude Code (PATH, sinon celui embarqué dans Claude Desktop).
#>
param([string]$Root = "", [int]$Port = 8791, [string]$Name = $env:COMPUTERNAME, [string[]]$Peers = @(),
      [string[]]$ProjectRoots = @(), [string[]]$TrustNodes = @(), [switch]$BindTailscale, [switch]$Serve, [int]$ServePort = 8792, [switch]$NoAutostart, [switch]$NoStart, [switch]$Uninstall)
$ErrorActionPreference = "Continue"   # (PS 5.1 : "Stop" transforme le stderr des commandes natives en erreur fatale)
$Src = Split-Path -Parent $PSScriptRoot      # dossier du pack (contient core\, remote\, config\)
if (-not $Root) {
  $cands = @("W:\ClaudyBot", "W:\ClaudeBot", "$env:USERPROFILE\ClaudyBot", "$env:USERPROFILE\ClaudeBot") | Where-Object { Test-Path "$_\core\daemon.py" }
  $Root = if ($cands) { $cands[0] } else { Join-Path $env:LOCALAPPDATA "ClaudyBotRemote" }
}
New-Item -ItemType Directory -Force -Path (Join-Path $Root "state") | Out-Null
$Log = Join-Path $Root "state\remote-install.log"
function L($m) { $l = "$(Get-Date -Format s) $m"; Add-Content -Path $Log -Value $l -Encoding UTF8; Write-Host $l }
$RunKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$ManF = Join-Path $Root "state\remote-install.json"
function TS([string[]]$a) {   # tailscale CLI avec délai (le CLI peut attendre indéfiniment si une option du tailnet manque)
  $exe = (Get-Command tailscale -ErrorAction SilentlyContinue).Source; if (-not $exe) { $exe = "C:\Program Files\Tailscale\tailscale.exe" }
  $o = Join-Path $env:TEMP "cb-ts-out.txt"; $e = Join-Path $env:TEMP "cb-ts-err.txt"
  $p = Start-Process $exe -ArgumentList $a -NoNewWindow -PassThru -RedirectStandardOutput $o -RedirectStandardError $e
  if (-not $p.WaitForExit(20000)) { Stop-Process -Id $p.Id -ErrorAction SilentlyContinue; return "délai dépassé (20 s)" }   # on n'arrête que notre propre appel
  return ((Get-Content $o, $e -ErrorAction SilentlyContinue) -join " ")
}

if ($Uninstall) {
  Remove-ItemProperty -Path $RunKey -Name "ClaudyBotRemote" -ErrorAction SilentlyContinue; Remove-ItemProperty -Path $RunKey -Name "ClaudeBotRemote" -ErrorAction SilentlyContinue; L "démarrage auto retiré"
  foreach ($o in @("--tcp=$ServePort", "--http=$ServePort", "--https=443")) { try { TS @("serve", $o, "off") | Out-Null } catch { } }
  L "tailscale serve désactivé (ports $ServePort et 443 retirés)"
  L "Le serveur en cours s'arrêtera à la prochaine fermeture de session (on ne tue aucun processus). Fichiers conservés dans $Root."
  exit 0
}

L "=== install ClaudyBot Remote -> $Root (port $Port, nom $Name)"
# 0. migration depuis l'ancien nom (ClaudeBot -> ClaudyBot) : données gardées, ancien démarrage auto retiré, retour arrière journalisé
$OldRoot = Join-Path $env:LOCALAPPDATA "ClaudeBotRemote"; $OldRunName = "ClaudeBotRemote"; $migrated = $null
if ((Test-Path "$OldRoot\state") -and -not (Test-Path "$Root\core") -and ($Root -ne $OldRoot)) {   # (le dossier state du nouveau Root vient d'être créé plus haut : on teste core\)
  L "migration : $OldRoot -> $Root (copie ; l'ancien dossier est conservé tant que la nouvelle version n'a pas démarré)"
  New-Item -ItemType Directory -Force $Root | Out-Null
  Copy-Item "$OldRoot\*" $Root -Recurse -Force
  $oc = Join-Path $Root "config\claudebot.local.json"; $nc = Join-Path $Root "config\claudybot.local.json"
  if ((Test-Path $oc) -and -not (Test-Path $nc)) { Copy-Item $oc $nc; L "config : claudebot.local.json -> claudybot.local.json (ancien fichier conservé)" }
  if (Test-Path $nc) { $t = [IO.File]::ReadAllText($nc); [IO.File]::WriteAllText($nc, $t.Replace("ClaudeBotRemote", "ClaudyBotRemote"), (New-Object Text.UTF8Encoding($false))); L "config : chemins ClaudeBotRemote -> ClaudyBotRemote (project_roots)" }
  $ocfg = Join-Path $Root "config\claudebot.config.json"; if (Test-Path $ocfg) { Remove-Item $ocfg -Force }   # remplacée par claudybot.config.json (fournie par le pack)
  $migrated = @{ from = $OldRoot; to = $Root; runkey_before = (Get-ItemProperty -Path $RunKey -Name $OldRunName -ErrorAction SilentlyContinue).$OldRunName }
}
$man = @{ ts = (Get-Date -Format s); root = $Root; created = @(); runkey = $false; serve = $false; local_before = $null }
# 1. prérequis
function Find-Python {
  # « python » peut être le raccourci du Microsoft Store : on exécute chaque candidat avant de le retenir
  $c = @(Get-Command python -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
  $launcher = (Get-Command py -ErrorAction SilentlyContinue).Source
  if ($launcher) { try { $c += (& $launcher -3 -c "import sys;print(sys.executable)" 2>$null) } catch { } }
  $c += @(Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$env:ProgramFiles\Python3*\python.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | ForEach-Object { $_.FullName })
  foreach ($p in $c) {
    if ($p -and (Test-Path $p)) { try { if ((& $p -c "import sys;print(int(sys.version_info>=(3,10)))" 2>$null) -eq "1") { return $p } } catch { } }
  }
}
$py = Find-Python
if (-not $py) { L "Python 3.10 ou plus récent est introuvable."; throw "Installez Python depuis https://www.python.org/downloads/ (cochez « Add python.exe to PATH »), puis relancez." }
$pyw = Join-Path (Split-Path $py) "pythonw.exe"; if (-not (Test-Path $pyw)) { $pyw = $py }
L "python : $py"
$node = (Get-Command node -ErrorAction SilentlyContinue).Source; L ("node : " + ($(if ($node) { $node } else { "absent (push désactivé)" })))
& $py -c "import importlib.util as u, sys; sys.exit(0 if u.find_spec('keyring') else 1)"
if ($LASTEXITCODE -ne 0) { L "coffre : module keyring absent -> Gestionnaire d'identification Windows via advapi32 (aucune installation)" }
# 2. fichiers (le code seulement ; config/local, state/, memory/ jamais écrasés)
$marker = Join-Path $Root ".remote-standalone"           # racine créée par cet installeur (pas une install ClaudyBot complète)
$full = (Test-Path (Join-Path $Root "core\daemon.py")) -and -not (Test-Path $marker)
if (-not $full) { Set-Content -Path $marker -Value "ClaudyBot Remote autonome" -Encoding ASCII }
$dirs = if ($full -and ($Src -ne $Root)) { @("remote") } elseif ($Src -eq $Root) { @() } else { @("core", "remote") }
foreach ($d in $dirs) {
  $dst = Join-Path $Root $d
  if (Test-Path $dst) { $bak = "$dst.bak-$(Get-Date -Format yyyyMMddHHmmss)"; Copy-Item $dst $bak -Recurse; $man.created += "backup:$bak" }
  Copy-Item (Join-Path $Src $d) $Root -Recurse -Force; L "copié $d"
}
if (-not $full -and -not (Test-Path (Join-Path $Root "config\claudybot.config.json"))) {
  New-Item -ItemType Directory -Force (Join-Path $Root "config") | Out-Null
  Copy-Item (Join-Path $Src "config\claudybot.config.json") (Join-Path $Root "config\"); L "config de base copiée"
}
foreach ($d in @("memory", "routines", "agents")) { New-Item -ItemType Directory -Force (Join-Path $Root $d) | Out-Null }
$e2e = Join-Path $Root "e2e-test"; New-Item -ItemType Directory -Force $e2e | Out-Null
# 3. config locale (fusion, sauvegarde avant)
$lf = Join-Path $Root "config\claudybot.local.json"
$local = if (Test-Path $lf) { $man.local_before = (Get-Content $lf -Raw); $man.local_before | ConvertFrom-Json } else { [pscustomobject]@{} }
$tsExe = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $tsExe -and (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe")) { $tsExe = "$env:ProgramFiles\Tailscale\tailscale.exe" }
$me = $null; if ($tsExe) { try { $st = & $tsExe status --json | ConvertFrom-Json; $me = $st.User."$($st.Self.UserID)".LoginName } catch {} }
if (-not $me) { L "Tailscale absent ou non connecté : l'application marche sur ce PC. Pour le téléphone, installez Tailscale puis relancez cet installeur avec -Serve." }
$rc = if ($local.PSObject.Properties["remote"]) { $local.remote } else { [pscustomobject]@{} }
$rc | Add-Member -Force NoteProperty enabled $true
# relancer l'installeur (mise à jour) garde les réglages en place, sauf option donnée explicitement
foreach ($k in @(@("port", "Port", $Port), @("name", "Name", $Name), @("bind_tailscale", "BindTailscale", [bool]$BindTailscale))) {
  if ($PSBoundParameters.ContainsKey($k[1]) -or -not $rc.PSObject.Properties[$k[0]]) { $rc | Add-Member -Force NoteProperty $k[0] $k[2] }
}   # défaut : accès par tailscale serve, pas de pare-feu à toucher
$Port = [int]$rc.port
if ($TrustNodes) { $rc | Add-Member -Force NoteProperty peer_nodes @($TrustNodes) }   # PC pairs reconnus par identité Tailscale (sans secret)
if ($me -and -not ($rc.PSObject.Properties["allowed_logins"] -and $rc.allowed_logins)) { $rc | Add-Member -Force NoteProperty allowed_logins @($me) }
$pr = @($e2e) + $ProjectRoots + @($(if ($rc.PSObject.Properties["project_roots"]) { $rc.project_roots } else { @() })) | Select-Object -Unique
$rc | Add-Member -Force NoteProperty project_roots @($pr)
if ($Peers) { $rc | Add-Member -Force NoteProperty peers @($Peers | ForEach-Object { $n, $u = $_ -split "=", 2; $us = @($u -split "\|"); @{ name = $n; url = $us[0]; urls = $us } }) }   # "Nom=adresse1|adresse2" : essayées dans l'ordre
if ($Serve) { $rc | Add-Member -Force NoteProperty proxy_protocol $true }
$local | Add-Member -Force NoteProperty remote $rc
[IO.File]::WriteAllText($lf, ($local | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
L "config locale : allowed_logins=$(@($rc.allowed_logins | Where-Object { $_ }).Count) identité(s), peers=$(@($rc.peers | Where-Object { $_ }).Count), project_roots=$(@($pr).Count)"
# 4. secrets : jeton de proxy généré dans le coffre (jamais affiché). PIN : Monsieur lui-même (setup pin).
Push-Location $Root
$env:CLAUDYBOT_ROOT = $Root
& $py -m remote.server.setup proxy-gen | Out-Null
if ($node) { & $py -c "import sys; sys.path.insert(0,'.')`ntry:`n from core import vault; from remote.server import push; print('vapid', 'présent' if vault.get('REMOTE_VAPID_PUBLIC') else push.generate())`nexcept OSError as e: print('vapid : coffre indisponible dans cette session (ssh ?) -> setup vapid plus tard')" 2>&1 | ForEach-Object { L "$_" } }
Pop-Location
# 5. démarrage automatique (HKCU\Run : utilisateur, pas d'admin) + démarrage immédiat
$cmd = "`"$pyw`" `"$(Join-Path $Root 'remote\server\server.py')`""
if (-not $NoAutostart) { Set-ItemProperty -Path $RunKey -Name "ClaudyBotRemote" -Value $cmd; $man.runkey = $true; L "démarrage auto : HKCU\Run\ClaudyBotRemote" }
if (-not $NoStart) {
  $busy = Get-NetTCPConnection -State Listen -LocalPort $Port -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue
  $arg = "`"$(Join-Path $Root 'remote\server\server.py')`""
  if ($busy) { $arg += " --replace"; L "port $Port déjà écouté : la nouvelle version demande à l'ancienne de s'arrêter proprement (rien n'est tué)" }
  # Win32_Process.Create : le serveur survit à la fin d'une session ssh (hors job de sshd), sans admin, fenêtre cachée
  # un coffre à part (essais) n'est transmis qu'à un processus enfant ordinaire
  $r = if ($env:CLAUDYBOT_VAULT_SERVICE) { $null } else { Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$pyw`" $arg"; CurrentDirectory = $Root } }
  if (-not $r -or $r.ReturnValue -ne 0) { Start-Process -FilePath $pyw -ArgumentList $arg -WorkingDirectory $Root -WindowStyle Hidden }
  Start-Sleep 4
  $ok = Get-NetTCPConnection -State Listen -LocalPort $Port -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue
  L ("serveur : " + $(if ($ok) { "à l'écoute sur 127.0.0.1:$Port (PID $($ok[0].OwningProcess))" } else { "PAS démarré — voir state\errors.jsonl" }))
  if ($migrated -and $ok) {
    Remove-ItemProperty -Path $RunKey -Name $OldRunName -ErrorAction SilentlyContinue; L "ancien démarrage auto retiré : HKCU\Run\$OldRunName"
    $ret = "$OldRoot.migre-" + (Get-Date -Format yyyyMMddHHmmss)
    try { Rename-Item $OldRoot $ret -ErrorAction Stop; New-Item -ItemType Directory $OldRoot | Out-Null
      Set-Content "$OldRoot\DEPLACE-VERS-ClaudyBotRemote.txt" "ClaudeBot a ete renomme ClaudyBot. Les donnees sont dans $Root ; l'ancien contenu est conserve dans $ret. Retour arriere : voir state\remote-install.log." -Encoding UTF8
      $migrated.old_kept = $ret; L "ancien dossier conservé : $ret (note laissée à l'ancien emplacement)" }
    catch { L "ancien dossier non renommé (encore utilisé ?) : $OldRoot — sans conséquence" }
    L "retour arrière migration : arrêter le serveur, supprimer $Root, renommer $($migrated.old_kept) en $OldRoot, recréer HKCU\Run\$OldRunName = $($migrated.runkey_before)"
  }
}
# 6. tailscale serve (tailnet uniquement ; jamais funnel)
if ($Serve) {
  # TCP brut + PROXY protocol : aucun certificat HTTPS requis, accessible par IP Tailscale ou nom, et le serveur voit la vraie source (whois)
  $old = TS @("serve", "--http=$ServePort", "off"); $out = TS @("serve", "--bg", "--tcp=$ServePort", "--proxy-protocol=1", "tcp://127.0.0.1:$Port")
  L "tailscale serve : $out"; $man.serve = $true; $man.serve_port = $ServePort
  L "retour arrière : tailscale serve --tcp=$ServePort off   (ou install-remote.ps1 -Uninstall)"
}
if ($migrated) { $man.migrated = $migrated }
[IO.File]::WriteAllText($ManF, ($man | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))
L "=== fini. PIN : à la première ouverture de l'appli (écran « Créez votre PIN »), ou en local : cd `"$Root`" ; python -m remote.server.setup pin"
