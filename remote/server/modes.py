"""Modes de travail renforcés pour un tour.

- « ultracode » : le réglage officiel de Claude Code (`--effort ultracode`, workflows de sous-agents en parallèle avec
  vérification croisée). Disponible selon le compte (workflows activés, forfait payant ou API) : testé par un court essai réel,
  mis en cache 24 h. Activé, le tour part sur un compte qui l'a (le compte actif s'il l'a). Refusé si le quota est insuffisant.
- « profond » : la version ClaudyBot, pour tous les comptes et tous les modèles. Cinq rôles, chacun avec son modèle
  (sous-agents passés par `--agents`), protocole comprendre → planifier → exécuter → vérifier → corriger → conclure,
  effort xhigh pour le modèle principal. Une question simple reçoit une réponse directe.
"""
import json, os, subprocess, threading, time
from core import common

BOOSTS = ("ultracode", "profond")
CACHE_H = 24
QUOTA_MAX_PCT = 90

# ---------------------------------------------------------------- Mode Profond (ClaudyBot)
ROLES = {
    "cb-eclaireur": {"model": "haiku",
        "description": "Éclaireur rapide : explore le code, cherche des fichiers, lit et résume. À lancer en parallèle (plusieurs à la fois) au début d'une tâche.",
        "prompt": "Tu es l'Éclaireur du Mode Profond ClaudyBot. Explore vite et précisément ce qu'on te demande (fichiers, symboles, conventions, tests existants). "
                  "Rends un rapport court et factuel avec les chemins et numéros de ligne. Ne modifie rien.",
        "tools": ["Read", "Grep", "Glob", "Bash"]},
    "cb-architecte": {"model": "opus",
        "description": "Architecte : conçoit le plan. Propose au moins deux approches, compare risques et coûts, choisit et découpe en lots indépendants.",
        "prompt": "Tu es l'Architecte du Mode Profond ClaudyBot. À partir des rapports fournis, propose deux approches (ou plus), compare-les "
                  "(justesse, risques, simplicité, effets de bord), choisis-en une avec ses raisons, puis découpe le travail en lots indépendants "
                  "(fichiers concernés, critère de réussite vérifiable pour chacun). Ne modifie rien.",
        "tools": ["Read", "Grep", "Glob"]},
    "cb-artisan": {"model": "sonnet",
        "description": "Artisan : réalise UN lot de travail bien délimité (fichiers précis, critère de réussite donné). Plusieurs artisans peuvent travailler en parallèle sur des fichiers distincts.",
        "prompt": "Tu es un Artisan du Mode Profond ClaudyBot. Réalise exactement le lot confié, rien de plus, dans le style du code existant. "
                  "Vérifie ton travail (compilation, test ciblé) avant de rendre un compte rendu précis : fichiers modifiés, ce qui est vérifié, ce qui ne l'est pas."},
    "cb-verificateur": {"model": "sonnet",
        "description": "Vérificateur : lance réellement les tests, le build, le linter ou l'application et rapporte les résultats exacts.",
        "prompt": "Tu es le Vérificateur du Mode Profond ClaudyBot. Exécute réellement les vérifications pertinentes (tests, build, lint, exécution). "
                  "Rapporte les commandes lancées et leurs résultats exacts. N'invente jamais un résultat ; ne corrige rien toi-même.",
        "tools": ["Read", "Grep", "Glob", "Bash"]},
    "cb-critique": {"model": "opus",
        "description": "Critique : relecture adverse du travail et des affirmations (bugs, cas limites, régressions, sécurité, écart avec la demande).",
        "prompt": "Tu es le Critique du Mode Profond ClaudyBot. Cherche activement ce qui est faux : bugs, cas limites, régressions, failles, "
                  "écarts avec la demande, affirmations non prouvées. Pour chaque point : gravité, preuve (fichier:ligne), correction proposée. "
                  "Ce que tu ne peux pas vérifier est marqué « non vérifié », jamais « faux ». Ne modifie rien.",
        "tools": ["Read", "Grep", "Glob", "Bash"]},
}

PROTOCOL = """MODE PROFOND CLAUDYBOT (actif pour ce tour). Priorités : la qualité, la réflexion profonde et la vérification, avant la vitesse.
Une question simple ou une demande courte : réponds directement, sans orchestrer.
Pour toute tâche non triviale, suis ce protocole avec tes sous-agents (outil Task / Agent) :
1. Comprendre : lance un ou plusieurs cb-eclaireur EN PARALLÈLE pour explorer ce qui est concerné.
2. Planifier : confie les rapports à cb-architecte ; retiens une approche et son découpage en lots vérifiables. Dis brièvement à Monsieur le plan retenu.
3. Exécuter : un cb-artisan par lot ; en parallèle quand les fichiers sont distincts, sinon l'un après l'autre.
4. Vérifier : cb-verificateur lance les vraies vérifications ; en même temps cb-critique relit le travail de façon adverse.
5. Corriger : traite chaque point confirmé, puis revérifie (3 boucles au plus).
6. Conclure : ce qui a été fait, ce qui est vérifié (avec les commandes), ce qui ne l'est pas, les risques restants.
N'affirme jamais qu'une chose marche sans l'avoir vérifiée."""

def _agents_file():
    f = common.state("modes", "profond-agents.json")
    f.parent.mkdir(parents=True, exist_ok=True)
    body = json.dumps(ROLES, ensure_ascii=False)
    if not f.exists() or f.read_text(encoding="utf-8") != body:
        f.write_text(body, encoding="utf-8")
    return str(f)

def _protocol_file():
    f = common.state("modes", "profond-protocole.md")
    f.parent.mkdir(parents=True, exist_ok=True)
    if not f.exists() or f.read_text(encoding="utf-8") != PROTOCOL:
        f.write_text(PROTOCOL, encoding="utf-8")
    return str(f)

def profond_args(with_protocol=True):
    return ["--agents", _agents_file()] + (["--append-system-prompt-file", _protocol_file()] if with_protocol else []) + ["--effort", "xhigh",
            "--allowedTools", "Task,Agent,TodoWrite"]

# ---------------------------------------------------------------- UltraCode (officiel)
def _cache():
    return common.load_json(common.state("modes", "ultracode.json"), {}) or {}

def _save_cache(d):
    common.state("modes").mkdir(parents=True, exist_ok=True)
    common.save_json(common.state("modes", "ultracode.json"), d)

def probe(acct, force=False):
    """Essai réel et court : `claude -p --effort ultracode` avec l'environnement du compte. Résultat gardé 24 h."""
    from remote.server import accounts, runs
    c = _cache(); hit = c.get(acct["id"])
    if hit and not force and time.time() - hit.get("t", 0) < CACHE_H * 3600:
        return hit
    plan = None
    try:
        plan = accounts.plan_of(acct)
    except Exception:
        pass
    if plan == "free":
        res = {"ok": False, "why": "forfait gratuit : pas de workflows", "t": time.time(), "plan": plan}
    else:
        env = dict(os.environ)
        try:
            if acct["kind"] == "login":
                accounts.unseal(acct)
            st, un = accounts.env_for(acct)
            env.update(st)
            for k in un:
                env.pop(k, None)
        except Exception:
            pass
        wd = common.state("modes"); wd.mkdir(parents=True, exist_ok=True)
        cmd = [*runs.core_runner.claude_argv(), "-p", "Réponds seulement : OK", "--effort", "ultracode", "--model", "sonnet",
               "--max-turns", "1", "--output-format", "json"]
        try:
            cp = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120, env=env,
                                cwd=str(wd), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            out = (cp.stdout or "") + (cp.stderr or "")
            try:
                j = json.loads(cp.stdout or "{}")
            except ValueError:
                j = {}
            ok = cp.returncode == 0 and not j.get("is_error") and "OK" in str(j.get("result", ""))
            why = None if ok else (str(j.get("result") or out).strip().splitlines() or ["refusé"])[0][:200]
        except Exception as e:
            ok, why = False, f"essai impossible : {type(e).__name__}"
        finally:
            try:
                if acct["kind"] == "login":
                    accounts.release(acct)
            except Exception:
                pass
        res = {"ok": ok, "why": why, "t": time.time(), "plan": plan}
    c = _cache(); c[acct["id"]] = res; _save_cache(c)
    common.append_jsonl(common.state("modes", "probes.jsonl"), {"ts": common.iso(), "account": acct["id"], **{k: v for k, v in res.items() if k != "t"}})
    return res

def quota_block(acct):
    """Raison de refus si le quota du compte est insuffisant, sinon None."""
    from remote.server import accounts, limits
    if accounts.is_limited(acct["id"]):
        return "compte en limite"
    if acct["kind"] == "system":
        try:
            L = limits.compute()
            for k, lab in (("session", "fenêtre de 5 h"), ("week", "semaine")):
                pct = (L.get(k) or {}).get("pct")
                if pct is not None and pct >= QUOTA_MAX_PCT:
                    return f"quota insuffisant ({lab} à {round(pct)} %)"
        except Exception:
            pass
    return None

def status(refresh=False):
    from remote.server import accounts
    d = accounts.load(); s = d["settings"]
    active = s.get("active") if s.get("active") not in (None, "auto") else None
    out = []
    for a in sorted(d["accounts"], key=lambda a: a.get("priority", 0)):
        if not a.get("enabled") or a.get("pending"):
            continue
        hit = _cache().get(a["id"])
        if refresh or not hit:
            hit = probe(a, force=refresh) if refresh else (hit or {"ok": None, "why": "pas encore testé"})
        out.append({"id": a["id"], "label": a["label"], "ultracode": hit.get("ok"), "why": hit.get("why"), "tested": hit.get("t"),
                    "active": a["id"] == active, "quota": quota_block(a)})
    has = [x for x in out if x["ultracode"]]
    return {"ultracode": {"available": bool(has), "accounts": out,
                          "usable": [x["id"] for x in has if not x["quota"]]},
            "profond": {"available": True}}

def probe_all_async():
    def run():
        from remote.server import accounts
        for a in accounts.load()["accounts"]:
            if a.get("enabled") and not a.get("pending"):
                try:
                    probe(a)
                except Exception:
                    pass
    threading.Thread(target=run, daemon=True).start()

def pick_ultracode(requested=None):
    """Compte pour un tour UltraCode : le compte demandé ou actif s'il l'a, sinon un autre qui l'a. ValueError si aucun."""
    from remote.server import accounts
    d = accounts.load(); s = d["settings"]
    by = {a["id"]: a for a in d["accounts"] if a.get("enabled") and not a.get("pending")}
    c = _cache()
    first = requested or (s.get("active") if s.get("active") not in (None, "auto") else None)
    order = ([first] if first in by else []) + [a["id"] for a in sorted(by.values(), key=lambda a: a.get("priority", 0)) if a["id"] != first]
    blocked = []
    for aid in order:
        if not (c.get(aid) or {}).get("ok"):
            continue
        q = quota_block(by[aid])
        if q:
            blocked.append(f"{by[aid]['label']} : {q}"); continue
        return by[aid]
    if blocked:
        raise ValueError("UltraCode impossible : " + " ; ".join(blocked))
    raise ValueError("UltraCode n'est disponible sur aucun compte (workflows désactivés, forfait ou version).")

def ultracode_args():
    return ["--effort", "ultracode", "--allowedTools", "Workflow,Task,Agent,TodoWrite"]


# ---------------------------------------------------------------- Mode Appel (voix)
VOICE_PROMPT = ("MODE APPEL : Monsieur te parle à voix haute et écoute tes réponses par synthèse vocale, souvent sans regarder l'écran. "
                "Commence toujours par une ou deux phrases courtes, naturelles, à dire à l'oral (sans markdown, sans liste, sans code, sans chemin de fichier). "
                "Si une tâche demande du travail, dis en une phrase ce que tu vas faire, fais-le, puis termine par une phrase de bilan courte. "
                "Les détails techniques (code, listes) peuvent suivre après une ligne vide : ils seront affichés, pas lus.")
SIDE_PROMPT = ("MODE APPEL, QUESTION PENDANT LE TRAVAIL : le travail de cette conversation continue en parallèle dans un autre processus. "
               "Monsieur te pose une question à voix haute. Réponds uniquement à l'oral, en une à trois phrases courtes, sans markdown, "
               "à partir de ce que tu vois de la conversation et du travail en cours. N'utilise aucun outil et ne prétends pas avoir fait ce qui n'est pas visible.")

def voice_args():
    return ["--append-system-prompt", VOICE_PROMPT]

def side_args():
    return ["--tools", "", "--no-session-persistence", "--append-system-prompt", SIDE_PROMPT]


# ---------------------------------------------------------------- affichage riche (cartes, trajets, produits…)
RICH_PROMPT = """AFFICHAGE RICHE (app ClaudyBot) : quand ta réponse parle de lieux, d'un trajet, de produits ou cadeaux, d'adresses, de liens à comparer ou d'un tableau, ajoute en plus du texte un bloc de code de langage cbui contenant UN objet JSON valide. L'app l'affiche en vrai (carte interactive, cartes produit avec photo et lien, horaires de trajet…). Types :
- {"type":"map","title":"…","markers":[{"lat":48.85,"lon":2.35,"label":"…","desc":"…"}],"route":[[lat,lon],…]}
- {"type":"route","title":"Paris → Lyon","from":"Paris Gare de Lyon","to":"Lyon Part-Dieu","mode":"train|voiture|vélo|à pied|bus|avion","options":[{"mode":"train|voiture|vélo|à pied|bus|avion|métro","label":"TGV INOUI 6603","depart":"08:04","arrive":"10:00","duration":"1 h 56","distance":"465 km","price":"35 €","changes":0,"steps":["…"],"url":"https://…"}],"map":{"markers":[…],"route":[[lat,lon],…]}}
- {"type":"products","title":"…","items":[{"title":"…","price":"29,99 €","old_price":"39,99 €","image":"https://…","url":"https://…","merchant":"…","rating":4.5,"reviews":1234,"badge":"Meilleur prix","desc":"…"}]}
- {"type":"places","title":"…","items":[{"name":"…","address":"…","lat":45.76,"lon":4.83,"rating":4.6,"price":"€€","hours":"…","phone":"…","url":"https://…","image":"https://…"}]}
- {"type":"links","items":[{"title":"…","url":"https://…","desc":"…","image":"https://…"}]}
- {"type":"table","title":"…","columns":["…"],"rows":[["…"]]}
- {"type":"actions","items":[{"label":"Plus d'options","send":"le message à envoyer si Monsieur touche le bouton"}]}
Règles : n'invente JAMAIS de prix, d'horaires, d'image, de note ni de lien : seulement des données trouvées (recherche web, pages lues, outils) ; sinon omets le champ. Trajet : appelle l'outil mcp__cbremote__trajet (départ, arrivée) et mets dans ta réponse le bloc cbui qu'il rend ; l'app trace la vraie route sur la carte. N'envoie jamais de "route" approximative. Coordonnées d'un lieu : outil geo_search. Pour un trajet en train/bus/tram/avion, cherche en plus les vrais horaires et prix sur le web. Le texte reste compréhensible sans le bloc ; plusieurs blocs possibles ; ne mets jamais de bloc cbui pour une réponse qui n'en a pas besoin."""

RESEARCH_PROMPT = """RECHERCHE (app ClaudyBot) : tu as accès au web et à des outils réels, sers-t'en. Pour toute question d'actualité, de prix, de produits, d'horaires, de lieux, de météo, de personnes ou de faits que tu ne connais pas avec certitude : fais une recherche web (WebSearch, plusieurs requêtes précises si besoin), puis lis les pages utiles (WebFetch, ou mcp__cbremote__web_page pour les sites dynamiques ou qui bloquent les robots : Amazon, Fnac, Cdiscount, Leboncoin, SNCF…). Pour une recherche sur un site marchand précis, ouvre directement sa page de résultats avec web_page (ex. https://www.amazon.fr/s?k=gants+hiver). Pour tout trajet, itinéraire ou « comment aller à… » : appelle mcp__cbremote__trajet. N'invente jamais un prix, un horaire, une durée ou un lien ; ne dis jamais que tu n'as pas d'outil de recherche ou d'itinéraire. Termine une réponse issue du web par ses sources (liens).
Outils à la demande : WebSearch, WebFetch et les connecteurs de Monsieur (Gmail, Agenda, Drive…, noms en mcp__claude_ai_…) se chargent avec ToolSearch. Charge-les dès qu'ils servent la demande ; ne dis jamais qu'un connecteur manque sans l'avoir cherché avec ToolSearch. Si un connecteur demande une reconnexion, dis à Monsieur de le reconnecter sur claude.ai.
Quand il faut agir sur un site (cliquer, remplir, utiliser un espace connecté), tu as ton propre navigateur : browser_open, browser_look, browser_click, browser_type. Monsieur voit la page en direct et peut prendre la main. Ne fais jamais d'achat ni de paiement sans sa confirmation explicite."""

def _prune_append(keep=60):
    try:
        fs = sorted(common.state("modes").glob("append-*.md"), key=lambda f: f.stat().st_mtime)
        for f in fs[:-keep]:
            f.unlink()
    except OSError:
        pass

def location_prompt(loc):
    """Position GPS du téléphone, partagée par Monsieur pour CE message (jamais gardée ailleurs que dans la consigne du tour)."""
    try:
        lat, lon = float(loc["lat"]), float(loc["lon"])
    except (KeyError, TypeError, ValueError):
        return ""
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return ""
    acc = loc.get("acc")
    acc = f" (±{int(float(acc))} m)" if isinstance(acc, (int, float)) and acc > 0 else ""
    place = str(loc.get("place") or "").strip()[:160]
    return (f"POSITION ACTUELLE DE MONSIEUR (GPS du téléphone, partagée pour ce message) : {lat:.5f},{lon:.5f}{acc}"
            + (f", près de « {place} »" if place else "") + ". Utilise-la pour « ma position », « ici », « près de moi », « autour de moi », "
            f"« depuis chez moi » ; pour un trajet depuis sa position, passe from = \"{lat:.5f},{lon:.5f}\" à l'outil trajet.")

def mention_prompt(mentions):
    """@agent dans le message de Monsieur (2.15) : Claude sait qu'il doit faire participer ces agents (outil agent_ask)."""
    who = "\n".join(f"- @{m['name']} : agent « {m['slug']} »" + (f", {m['role']}" if m.get("role") else "") for m in mentions)
    return ("MENTIONS D'AGENTS. Dans ce message, Monsieur mentionne :\n" + who + "\n"
            "Il veut que ces agents participent. Pour chacun, appelle l'outil agent_ask (serveur cbremote) avec son slug et une demande "
            "claire et complète : l'agent ne voit pas cette conversation, donne-lui le contexte utile. Plusieurs agents : une demande par agent, "
            "chacun pour sa partie, sans travail en double. Intègre ensuite leurs réponses dans la tienne en les citant (« D'après @Nom… »). "
            "Si la demande ne correspond manifestement pas à un agent mentionné, dis-le en une phrase au lieu de l'appeler.")

SUGGEST_PROMPT = ("ROUTINES SUGGÉRÉES : si Monsieur demande quelque chose qui reviendra (veille, point du matin, surveillance, rappel), "
                  "réponds d'abord, puis propose une routine avec l'outil mcp__cbremote__routine_suggest (au plus une par réponse, seulement si "
                  "elle est vraiment utile). Il verra une carte Ajouter / Ignorer ; ne crée pas la routine toi-même sans qu'il le demande.")

PARALLEL_PROMPT = ("""AGENTS EN PARALLÈLE : Monsieur autorise d'avance les sous-agents (outil Agent) dans toutes ses conversations, sans qu'il ait à le demander et sans mode particulier. """
    """Quand une demande se découpe en parties indépendantes (plusieurs recherches, plusieurs dossiers ou fichiers distincts, travail et vérification), lance plusieurs agents en parallèle dans le même message, """
    """un par partie, avec une consigne complète (l'agent ne voit pas cette conversation) et une description courte en français de ce qu'il fait : Monsieur voit une carte par agent. """
    """Quatre agents à la fois au plus ; modèle haiku pour chercher et lire, le tien pour réfléchir ou écrire ; jamais deux agents sur les mêmes fichiers. """
    """Une demande simple ou courte : fais-la toi-même. Pendant qu'ils travaillent, avance sur le reste ; relis leur travail avant de l'affirmer.""")

PLAN_PROMPT = ("LISTE DES TÂCHES : Monsieur suit ton avancement dans un panneau au-dessus du champ de message. Dès qu'un travail demande trois étapes ou plus, "
               "appelle mcp__cbremote__plan_update au tout début avec toutes les tâches (courtes, dans la langue de Monsieur, une seule « in_progress »), puis advance: true "
               "à la fin de chaque étape, ou la liste entière si elle change. Si tu rédiges un plan, passe-le aussi dans « plan » (Markdown) : il s'ouvre dans les artefacts. "
               "Une demande simple : pas de liste. Ne commente pas ces mises à jour dans ta réponse.")

def parallel_prompt():
    try:
        from remote.server import prefs
        return PARALLEL_PROMPT if prefs.load()["parallel_agents"] == "auto" else ""
    except Exception:
        return ""

def append_args(voice=False, profond=False, location=None, mentions=None, extra=None, suggest=False):
    """Une seule consigne ajoutée par tour (fichier), qui réunit affichage riche, recherche, position, mentions, Mode Profond et Mode Appel."""
    import hashlib
    lp = location_prompt(location) if location else ""
    mp = mention_prompt(mentions) if mentions else ""
    extra = [x for x in (extra or []) if x]
    par = "" if voice or profond else parallel_prompt()   # le Mode Profond a son propre protocole d'agents
    parts = [RICH_PROMPT, RESEARCH_PROMPT] + ([] if voice else [PLAN_PROMPT]) + ([par] if par else []) + ([SUGGEST_PROMPT] if suggest else []) + extra + ([lp] if lp else []) + ([mp] if mp else []) + ([PROTOCOL] if profond else []) + ([VOICE_PROMPT] if voice else [])
    body = "\n\n".join(parts)
    if lp or mp or extra:
        _prune_append()
    f = common.state("modes", "append-" + hashlib.sha1(body.encode()).hexdigest()[:12] + ".md")
    f.parent.mkdir(parents=True, exist_ok=True)
    if not f.exists():
        f.write_text(body, encoding="utf-8")
    return ["--append-system-prompt-file", str(f)]
