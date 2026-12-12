// ClaudyBot Remote : coque hors ligne (cache-first pour les assets, network-first pour index) + Web Push.
// Les appels /api/ ne sont jamais mis en cache.
const VERSION = "cbr-2.33.0"; const MEDIA = "cbr-media-1", MEDIA_MAX = 300;
const SHELL = ["/", "/index.html", "/manifest.webmanifest",
  "/css/tokens.css", "/css/app.css", "/css/screens.css", "/css/chat.css", "/css/claudy.css", "/css/agents.css", "/css/design.css", "/css/carnet.css",
  "/js/main.js", "/js/api.js", "/js/mock.js", "/js/state.js", "/js/ui.js", "/js/icons.js", "/js/md.js", "/js/mascot.js",
  "/js/screens/common.js", "/js/screens/home.js", "/js/screens/projects.js", "/js/screens/convos.js", "/js/screens/chat.js",
  "/js/screens/composer.js", "/js/screens/tasks.js", "/js/screens/memory.js", "/js/screens/settings.js", "/js/screens/inbox.js",
  "/js/screens/lock.js", "/js/screens/onboarding.js", "/js/screens/devices.js", "/js/screens/logs.js", "/js/screens/limites.js",
  "/js/claudy/api.js", "/js/cache.js", "/js/asks.js", "/js/pctools.js", "/js/profiles.js", "/js/palette.js", "/js/team.js", "/js/connectors.js", "/js/voice.js", "/js/speech.js", "/js/screens/voix.js", "/js/screens/recherche.js", "/js/screens/couts.js", "/js/screens/artefacts.js", "/js/screens/cloud.js", "/js/convmenu.js", "/js/quote.js", "/js/i18n.js", "/js/lang/en.js", "/js/lang/es.js", "/js/convflags.js", "/js/convprefs.js", "/js/screens/duel.js", "/js/screens/echanges.js", "/js/screens/sante.js", "/js/screens/maj.js", "/js/screens/entrepc.js", "/js/bio.js", "/js/guest.js", "/js/mailbox.js", "/js/memmap.js", "/js/addmenu.js", "/js/screens/bureau.js", "/js/artifacts.js", "/js/outbox.js", "/js/drafts.js", "/js/screens/absence.js", "/js/screens/navigateur.js", "/js/media.js", "/js/screens/fichiers.js", "/js/screens/code.js", "/js/diffview.js", "/js/term.js", "/js/screens/extensions.js", "/js/screens/comptes.js", "/js/screens/stockage.js", "/js/screens/importer.js", "/js/screens/contexte.js", "/js/screens/assistant.js",
  "/js/avatar.js", "/js/geo.js", "/js/screens/agents.js", "/js/screens/agent.js", "/js/call.js", "/js/polish.js", "/js/shot.js", "/js/shots.js", "/js/todo.js", "/js/tables.js", "/js/ecoute.js", "/js/idees.js", "/js/carnet.js", "/js/reunion.js", "/js/screens/notes.js", "/js/screens/reunions.js", "/js/publier.js", "/js/screens/publiees.js", "/js/screen.js", "/js/notes.js", "/js/capture.js", "/js/phonectl.js", "/js/copilot.js", "/js/later.js", "/js/agentcards.js", "/js/pcroute.js", "/js/screens/coffre.js", "/js/sharesheet.js", "/js/screens/skills.js", "/js/studio.js", "/js/richui.js",
  "/fonts/fraunces.woff2", "/fonts/fraunces-italic.woff2", "/fonts/instrument-sans.woff2", "/fonts/jetbrains-mono.woff2",
  "/icons/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/maskable-512.png", "/icons/badge-96.png"];

self.addEventListener("install", (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION && k !== MEDIA).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
async function trim(c) { const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - MEDIA_MAX))) await c.delete(k); }
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  // Médias (/api/raw) : déjà vus = affichés tout de suite, même hors ligne ; revalidés en arrière-plan (ETag). Jamais les Range (vidéo).
  if (e.request.method === "GET" && u.origin === location.origin && u.pathname === "/api/raw" && !u.searchParams.has("dl") && !e.request.headers.has("range")) {
    e.respondWith(caches.open(MEDIA).then(async (c) => {
      const hit = await c.match(e.request);
      const net = fetch(e.request).then(async (r) => { if (r.status === 200) { await c.put(e.request, r.clone()); trim(c); } return r; }).catch(() => hit || Response.error());
      return hit || net;
    }));
    return;
  }
  // 2.33 : images vues par Claude dans une conversation : elles ne changent jamais, une fois reçues elles restent (même PC éteint)
  if (e.request.method === "GET" && u.origin === location.origin && /\/api\/session\/[\w-]+\/image$/.test(u.pathname)) {
    e.respondWith(caches.open(MEDIA).then(async (c) => {
      const k = new URL(u); k.searchParams.delete("r");
      const hit = await c.match(k.href); if (hit) return hit;
      const r = await fetch(e.request); if (r.status === 200) { const cp = r.clone(); e.waitUntil(c.put(k.href, cp).then(() => trim(c)).catch(() => {})); } return r;
    }));
    return;
  }
  if (e.request.method !== "GET" || u.origin !== location.origin || ["/api/", "/internal/", "/artifact/", "/page/", "/invite/"].some((x) => u.pathname.startsWith(x))) return;   // jamais en cache
  const isDoc = e.request.mode === "navigate" || u.pathname === "/" || u.pathname.endsWith(".html");
  if (isDoc) {
    e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const cp = r.clone(); caches.open(VERSION).then((c) => c.put("/index.html", cp)); } return r; })
      .catch(() => caches.match("/index.html")));
    return;
  }
  e.respondWith(caches.open(VERSION).then((c) => c.match(e.request)).then((m) => m || fetch(e.request, { cache: "no-cache" }).then((r) => {
    if (r.ok) { const cp = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, cp)); } return r; })));
});
self.addEventListener("push", (e) => {
  let d = { title: "ClaudyBot", body: "Tour terminé.", url: "/" };
  try { d = { ...d, ...e.data.json() }; } catch { /* texte brut */ }
  e.waitUntil(self.registration.showNotification(d.title, { body: d.body, icon: "/icons/icon-192.png", badge: "/icons/badge-96.png", data: { url: d.url }, tag: d.tag || "cbr-turn", vibrate: [12, 60, 12] }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ("focus" in c) { c.navigate(url); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
