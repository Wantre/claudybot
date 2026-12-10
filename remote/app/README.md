# ClaudyBot Remote : app mobile (PWA)

Vanilla JS (modules ES), sans build ni CDN. Polices OFL embarquées. Compatible avec la CSP du serveur (`script-src 'self'`, `style-src 'self'` : aucun style inline).

## Modes
- **live** : `/api/me` répond en JSON → adaptateur `Live` (`js/api.js`), same-origin, cookie `cbr`, en-tête `X-CBR: 1`, SSE `/api/runs/:id/events?from=`.
- **démo** : `?mock` / `?demo`, réglage « Mode démo », `file://`, ou serveur injoignable → `js/mock.js` (aucun réseau).
- `?skipintro` saute l'onboarding (QA).

## Branché sur le serveur (remote/server/server.py)
| App | Route |
|---|---|
| verrou PIN, déconnexion | `POST /api/login`, `POST /api/logout`, `GET /api/me` |
| PC, relais multi-PC | `GET /api/pcs`, paramètre `?pc=` (sauf me/login/logout/pcs/push) |
| Projets, conversations, recherche | `GET /api/projects`, `GET /api/sessions?project&q&limit`, `GET /api/session/:id` |
| Agents, modèles | `GET /api/agents` |
| Tour : envoi, flux, arrêt | `POST /api/chat`, `GET /api/runs/:id/events` (reprise auto), `POST /api/runs/:id/cancel` |
| Permissions | événements `perm`/`perm_done`, `GET /api/permissions` (veille 20 s, onglet visible), `POST /api/permissions/:id` |
| Auto intelligent | `GET /api/route?text=` (aperçu du choix du routeur) |
| Notifications push | `POST /api/push/subscribe`, `/unsubscribe`, `/test` + `sw.js` (push, notificationclick) |

| Usage et budget | `GET /api/usage` (7 jours, mois/budget, par modèle ; détail brut dans `detail`) |
| Tâches | `GET /api/tasks`, `POST /api/tasks {action:"toggle", id}` |
| Routines | `GET /api/routines`, `POST /api/routines/:id/enable|disable|run` |
| Mémoire | `GET /api/memory`, `POST /api/memory {id?, scope, text}`, `DELETE /api/memory/:id` |
| État des PC | `GET /api/pcs` → `online`, `latency` (ms), `runs` (pairs sondés par le serveur) |
| Réflexion | événement SSE `thinking` ; historique `kind:"thinking"` |
| Pièces jointes binaires / images | `POST /api/upload {name, data(base64)}` → `id`, puis `POST /api/chat {attachments:[id]}` (15 Mo max) |
| Changer le PIN | `POST /api/pin {old, new}` (Réglages → Code PIN) |
| Reprise d'un tour en cours | `GET /api/session/:id` → `running` ; l'historique s'arrête avant ce tour, le flux est rejoué une fois depuis 0 |

Plus aucun écran n'est en « Aperçu » en live. La boîte de notifications reste un journal local au téléphone (fins de tour, permissions).

## Régénérer
`index.html` (splash SVG) et les icônes sont produits par `/workspace/claudybot-remote-work/tools/build-index.mjs` et `icons.mjs`.
