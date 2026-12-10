# ClaudyBot Remote — API du moteur (v2.0.0)

Pour le designer de l'interface (`remote/app`) et l'APK. Serveur stdlib Python, un par PC, port **8791**, écoute **127.0.0.1**
(+ IP Tailscale si `bind_tailscale`). Accès : `https://<pc>.<tailnet>.ts.net/` via `tailscale serve` (HTTPS), ou
`http://<ip-tailscale>:8791/` en direct dans le tailnet. JSON UTF-8 partout. Temps réel : **SSE** (pas de WebSocket :
SSE suffit, passe par `tailscale serve`, se reconnecte seul avec `Last-Event-ID`).

## Fichiers servis
- `GET /` et tout chemin hors `/api/` : fichiers de `remote/app/` (l'UI réelle). Si `remote/app/index.html` manque, c'est le client de test.
- `GET /_test/` : client de test minimal (toujours disponible).
- CSP stricte sur les fichiers servis : `default-src 'self'` (aucun script, style ou gestionnaire `on…=` en ligne ; images `data:` autorisées).

## Authentification (3 couches)
1. **Identité Tailscale** (obligatoire, sur toutes les routes, fichiers statiques compris).
   - Via `tailscale serve` : en-tête `Tailscale-User-Login`, pris en compte **uniquement** depuis 127.0.0.1.
   - En direct sur l'IP tailnet : `tailscale whois`.
   - Dans les deux cas, l'identité doit être dans `remote.allowed_logins`.
   - Sinon : `403 {"error":"accès refusé","reason":…}`.
2. **PIN** : `POST /api/login {"pin":"…"}` répond `{ok, token, expires_in}`.
   - Il pose aussi le cookie `cbr` (HttpOnly, SameSite=Strict, Secure en HTTPS).
   - Client web : le cookie suffit. APK/WebView d'une autre origine : `Authorization: Bearer <token>`.
   - Limite : 5 échecs / 15 min (login|ip), ensuite `429`.
   - Sans session valide : `401 {"error":"PIN requis"}`.
3. **CSRF** : tout `POST` doit porter `X-CBR: 1` (sinon `400`).

- **CORS** : désactivé, sauf pour les origines listées dans `remote.cors_origins` (ex. `"https://localhost"` pour Capacitor).
  - Préflight `OPTIONS` géré ; en-têtes autorisés : `Content-Type, Authorization, X-CBR, Last-Event-ID`.
- **Erreurs** : `{"error": "message en français"}` avec 400 / 401 / 403 / 404 / 429 / 500 / 502 (PC pair injoignable).

## Multi-PC
Ajouter `?pc=<nom>` à **n'importe quelle** route `/api/…`. Le PC courant relaie la requête au PC pair (un seul saut, SSE compris).
- La liste des PC vient de `GET /api/pcs`.
- Sans `pc`, la requête vise le PC qui la reçoit.

## Lecture
| Route | Réponse |
|---|---|
| `GET /api/me` | `{login, authed, pc, pin_set, vapid, version, claude}` (sans PIN : `authed:false`) |
| `GET /api/health` | `{ok, pc, version, active_runs}` |
| `GET /api/pcs` | `{pcs:[{name, self, online, latency, runs}]}` (pairs sondés via `/api/health`, 2,5 s max) |
| `GET /api/projects` | `{projects:[{id, name, cwd, sessions, updated, read_only}], roots:[…]}` |
| `GET /api/sessions?project=&q=&limit=100` | `{sessions:[{id, project, title, summary?, tags?, pinned?, last, updated, messages, cwd, read_only, running}]}`, les plus récentes d'abord |
| `GET /api/search?q=&project=&limit=40` | recherche plein texte dans **toutes** les conversations : `{hits:[{session_id, project, role, snippet, ts}]}` |
| `GET /api/session/<id>?limit=2000` | `{session:{…}, items:[{role:user/assistant, kind:text/tool/tool_result, text, name?, ts}]}` |
| `GET /api/agents` | `{agents:[{slug, name, model, role, purpose}], models:[{id,label}], efforts:[…], modes:[…]}` |
| `GET /api/commands?project=` | slash-commands : intégrées, utilisateur et projet, skills compris. `{commands:[{name, description, source}]}` |
| `GET /api/files?project=<id>&path=` | dossier : `{path, entries:[{name, dir, size, mtime}]}` |
| `GET /api/files?project=<id>&file=<chemin>` | fichier texte : `{path, size, text, truncated}` (texte expurgé) ; image ou pdf de 3 Mo max : `{base64, binary:true}` |
| `GET /api/git?project=` | `{branch, changes:[…]}` |
| `GET /api/runs[?all=1]` | tours en cours : `{runs:[{id, session_id, done, cwd, model, started}]}` |
| `GET /api/permissions` | demandes en attente : `{pending:[{id, run, tool, input}]}` |
| `GET /api/route?text=` | décision du routeur Auto (classe, modèle, effort, agent) |
| `GET /api/tasks` | `{tasks:[{id,title,project,status:"todo|doing|done",agent,due,raw_status}]}` |
| `GET /api/routines` | `{routines:[{id,title,desc,when,on,last:{ok,at,note}|null,model,machine,kind,agent}]}` |
| `GET /api/memory[?q=]` (`&raw=1` : fichiers bruts `{files}` ou `{hits}`) | `{memory:[{id,scope:"Profil|Règles|Préférences|Projets",text,updated,file}]}` (id = empreinte fichier+ligne) |
| `GET /api/usage?days=7` | `{currency,today,month,budget,days[7],labels[7],byModel:[{id,cost,turns}],turns,tokens,reset,mode,detail}` |
| `GET /api/session/<id>` | si un tour tourne encore : `running:{id,message,started,model,effort,events}` et `items` s'arrête avant ce tour |

**Accès aux fichiers** : lecture seule, uniquement dans le dossier d'un projet connu.
- Refusés : `.env*`, clés (`*.pem`, `*.key`, `id_*`…), `.git`, `node_modules`, identifiants, évasion `..`.

## Conversation (tour Claude)
`POST /api/chat` :
```json
{ "message": "texte ou /commande args",
  "session_id": "uuid (continuer)",
  "cwd": "dossier (nouvelle session)",
  "fork": false, "model": "auto|haiku|sonnet|opus", "effort": "low|medium|high|xhigh|max",
  "mode": "default|acceptEdits|plan", "agent": "slug", "attachments": ["id d'upload"] }
```

Comportement :
- `session_id` reprend la conversation ; avec `fork: true`, elle est copiée sous un nouvel id et l'originale reste intacte. Sans `session_id`, une nouvelle session démarre dans `cwd`.
- `cwd` doit être un dossier connu ou situé sous `remote.project_roots`.
- **Projets en lecture seule** (`never_modify` dans la config) : `403` sur toute demande de tour.
- `model: "auto"` : le routeur choisit le modèle et l'effort, et renvoie la classe.
- Les slash-commands sont transmises telles quelles à Claude Code.

Réponse : `{run, model, effort, class}`.

Upload d'abord, puis `attachments` :
- `POST /api/upload {"name":"capture.png","data":"<base64>"}` renvoie `{id, name, size}` ; 15 Mo max, gardé 7 jours.
- Claude lit le fichier via `--add-dir`.

### Flux SSE : `GET /api/runs/<run>/events[?from=N]`
Messages `data: {json}` avec `id: N` ; ping toutes les 15 s ; le flux se ferme après `done`.

| `t` | Champs | Sens |
|---|---|---|
| `start` | run, model, effort, agent, auto, class, fork, mode | tour lancé |
| `init` | session_id, model | id de session connu (nouvelle session / fork) |
| `delta` | text | morceau de texte en direct (à concaténer) |
| `text` | text | bloc de texte complet de l'assistant (remplace les deltas du bloc) |
| `tool` | name, input | appel d'outil (input JSON tronqué) |
| `tool_result` | text | résultat d'outil (tronqué, expurgé) |
| `perm` | id, tool, input | **demande de permission** : afficher Autoriser / Refuser |
| `perm_done` | id, decision | décision appliquée (`allow`, ou `deny` / délai de 10 min) |
| `error` | text | erreur de lancement |
| `done` | result, is_error, cost, session_id, limit, turns, usage, cancelled? | fin du tour. `limit:true` = quota Claude atteint (texte avec l'heure de reprise) |

### Actions sur un tour
- `POST /api/runs/<run>/cancel` : arrête le tour (seul notre processus `claude` est stoppé). Renvoie `{ok}`.
- `POST /api/permissions/<id> {"decision":"allow"|"deny"}` renvoie `{ok}`.
- `POST /api/runs/<run>/feedback {"signal":"positive"|"negative","note":"…"}` : 👍/👎. Alimente l'auto-réglage du routeur (`learn tune`, nuit).

## Sessions, organisation, auto-amélioration
- `POST /api/session/<id>/summarize` : titre, résumé et tags générés par un appel Haiku séparé ; la conversation n'est pas touchée. Renvoie `{title, summary, tags}`.
  - Option : `remote.auto_title: true` le fait seul à la fin d'un tour, si la session n'a pas encore de titre.
- `POST /api/session/<id>/title {"title":"…","tags":[…]}` · `POST /api/session/<id>/pin {"pinned":true}`.
  - Ces données sont rangées à part (`state/remote-meta.json`) ; les fichiers `.jsonl` de Claude ne sont jamais modifiés.
- `POST /api/lesson {"agent":"slug","text":"…"}` : leçon dans la mémoire de l'agent (refuse secrets et données personnelles).
- `POST /api/memory {"kind":"journal|profile|behavior|world|workstream:<slug>","fact":"…"}` : refuse les données personnelles (400).
- `POST /api/tasks {"action":"add","title":…}` ou `{"action":"start|done|block|review|todo","id":"CB-3","note":…}`.
- `POST /api/routines/<id>/enable|disable` : action explicite de l'utilisateur, qui vaut son OK.
- `POST /api/routines/<id>/run` : lance la routine maintenant, en arrière-plan (même chemin que le démon) ; `{ok:false,error:"déjà en cours"}` sinon.
- `POST /api/tasks {"action":"toggle","id":…}` : fait ↔ à faire.
- `POST /api/memory {"id"?, "scope", "text"}` : ajoute (sans id) ou modifie un souvenir ; changer de `scope` le déplace. `DELETE /api/memory/<id>` (ou `POST /api/memory/<id>/delete`) l'oublie ; la ligne retirée est gardée dans `state/changes.jsonl` (`undo`).
- `POST /api/pin {"old","new"}` : change le PIN de CE PC (`?pc=` pour un autre). Vérifie l'ancien, 6 chiffres min., même limite d'essais que la connexion, journalisé. Le premier PIN reste créé sur le PC (`setup pin`).
- Événement SSE `thinking {text}` : bloc de réflexion complet (un par bloc) ; `thinking_delta` existe aussi pour un affichage progressif. L'historique contient `kind:"thinking"`.

## Notifications push (Web Push, VAPID)
- La clé publique vient de `GET /api/me` (`vapid`).
- `POST /api/push/subscribe {"subscription": PushSubscription.toJSON()}` · `POST /api/push/unsubscribe {…}` · `POST /api/push/test`.
- Un push part à la fin de chaque tour : `{title, body, url:"/#/chat/<session>"}`.

## Exemple minimal (navigateur)
```js
const H = { "X-CBR": "1", "Content-Type": "application/json" };
await fetch("/api/login", { method: "POST", headers: H, body: JSON.stringify({ pin }) });
const { run } = await (await fetch("/api/chat", { method: "POST", headers: H,
  body: JSON.stringify({ session_id, message: "Continue", model: "auto" }) })).json();
const es = new EventSource(`/api/runs/${run}/events`);
es.onmessage = (m) => { const e = JSON.parse(m.data); if (e.t === "delta") out += e.text; if (e.t === "done") es.close(); };
```

## Fichiers d'état (par PC, `state/`)
- `remote.json` : battement.
- `remote-audit.jsonl` : connexions, refus, tours, permissions, fichiers lus.
- `remote-runs.jsonl` : tours, coût, modèle, classe.
- `remote-meta.json` : titres et résumés.
- `remote-push.json` : abonnements push.
- `remote-uploads/` : pièces jointes.

## ClaudyBot 2.3 : comptes, contexte, stockage, import, assistant

Toutes les routes suivent les mêmes règles (cookie de session + en-tête `X-CBR`, relais `?pc=` sauf `/api/setup`). Aucune réponse ne contient de secret.

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/accounts` | comptes (santé, abonnement, priorité), réglages, bascules récentes |
| GET | `/api/accounts/usage` | tours, jetons et coût par compte |
| POST | `/api/accounts` | `{action: create-login|add-token|add-apikey, label, …}` ; create-login renvoie `flow` |
| GET | `/api/accounts/login/<flow>` | état du relais `claude auth login` (`url`, `state`) |
| POST | `/api/accounts/login/<flow>/code|cancel|restart` | code collé par l'utilisateur, annulation, relance |
| POST | `/api/accounts/<id>` | modifier (label, enabled, priority, reserve_opus, plan_override) |
| POST | `/api/accounts/<id>/delete|refresh|clear-limit|simulate-limit|login` | actions (le compte du PC ne peut être ni supprimé ni déconnecté) |
| POST | `/api/accounts/settings` | `auto_switch`, `notify_switch`, `active`, `opus_account`, `retry_after_switch` |
| POST | `/api/accounts/order` | `{ids: [...]}` priorité |
| GET | `/api/limits/plan?account=` | limites réelles de l'abonnement (5 h masquée si absente, ex. Ultra vérifié) |
| GET | `/api/context?session&model&account` | fenêtre, réglage, jetons utilisés, seuil de compactage, options, suggestion |
| POST | `/api/context` | `{session_id?, value: auto|100000…1000000, model}` → `--autocompact` |
| GET | `/api/storage`, `/api/storage/disks` | disques détectés à chaud, emplacements, rangement par catégorie, suggestion |
| POST | `/api/storage/bench|location|location/<id>/delete|migrate|rollback|archive|setup` | mesure, emplacements (max Go), migration vérifiée sha256 avec retour arrière |
| GET | `/api/import/sources`, `/api/import/history` | sources détectées, imports passés |
| POST | `/api/import/plan`, `/api/import/<id>/apply|rollback` | aperçu (dry-run), import, retour arrière |
| GET/POST | `/api/setup` | état et étapes de l'assistant de démarrage |

Événement SSE nouveau : `{"t":"account_switch","from":{id,label},"to":{id,label},"reason","text"}` puis le tour reprend (`--resume`) sur l'autre compte.

## ClaudyBot 2.4 : médias, fichiers, cache

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/raw?project=<id>&file=<rel>` · `?cwd=<dossier>&file=` · `?path=<absolu>` · `?upload=<id>` | fichier brut (image, PDF, texte, audio, vidéo…). Confiné aux projets connus / racines autorisées / emplacements ClaudyBot ; secrets, `.git`, `node_modules`, liens sortants refusés (404). `ETag` + `304`, `Range` (206), `dl=1` force le téléchargement. HTML/SVG/JS jamais rendus (attachment + CSP sandbox). 200 Mo max. |
| POST | `/api/files/save` | `{project|cwd, dir, name, data: base64}` : photo / fichier du téléphone enregistré dans un projet (50 Mo max, jamais d'écrasement : « nom (1).ext », jamais dans un projet en lecture seule). |
| GET | toutes les routes JSON | `ETag` ; `If-None-Match` identique → `304` sans corps (cache IndexedDB de l'app). |
