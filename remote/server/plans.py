"""Liste des tâches de Claude (2.33) : ce que montre le panneau « À faire » au-dessus du champ de message.

La liste n'a pas de magasin à elle : Claude l'écrit avec un outil, l'appel est dans la conversation, et l'état se relit en la
parcourant. Elle suit donc la conversation partout (autre PC, conversation menée dans l'app Claude, réouverture).
Outils compris : le nôtre (plan_update), celui de l'app Claude (update_plan), TodoWrite, TaskCreate / TaskUpdate, et le plan du mode plan.

L'artefact : « Ouvrir dans les artefacts » publie la liste en page lisible, tenue à jour ensuite. Un plan rédigé y va tout seul."""
import datetime, html, re, threading
from core import common, redact

NAMES = {"mcp__cbremote__plan_update", "mcp__ccd_turn__update_plan", "TodoWrite", "TaskCreate", "TaskUpdate", "ExitPlanMode"}
STATUS = {"completed": "done", "done": "done", "in_progress": "doing", "doing": "doing", "pending": "todo", "todo": "todo", "cancelled": "skip", "skipped": "skip", "deleted": "skip"}
MAX_ITEMS, MAX_LABEL, MAX_TEXT = 60, 240, 40000
_lock = threading.Lock()


def _clean(s, n):
    return redact.redact(" ".join(str(s or "").split()))[:n]


def _items(raw):
    out = []
    for x in raw if isinstance(raw, list) else []:
        x = {"content": x} if isinstance(x, str) else x if isinstance(x, dict) else {}
        label = _clean(x.get("content") or x.get("text") or x.get("subject") or x.get("title"), MAX_LABEL)
        if label:
            it = {"text": label, "st": STATUS.get(str(x.get("status") or "pending").lower(), "todo")}
            now = _clean(x.get("activeForm"), MAX_LABEL)
            if now and now != label:
                it["now"] = now
            out.append(it)
    return out[:MAX_ITEMS]


def reduce(prev, name, inp, ts=None):
    """Nouvel état après un appel d'outil (prev n'est jamais modifié) ; prev si l'appel ne change rien."""
    if name not in NAMES or not isinstance(inp, dict):
        return prev
    p = {"items": [], "title": "", "text": "", "ids": [], **(prev or {})}
    items = [dict(x) for x in p["items"]]
    if name == "ExitPlanMode":
        if not str(inp.get("plan") or "").strip():
            return prev
        p["text"] = redact.redact(str(inp["plan"]))[:MAX_TEXT]
        items = []   # un plan qui vient d'être écrit remplace l'ancienne liste
    elif name == "TaskCreate":
        got = _items([{"content": inp.get("subject") or inp.get("description"), "activeForm": inp.get("activeForm")}])
        if not got:
            return prev
        if items and all(x["st"] in ("done", "skip") for x in items) and not p["ids"]:
            items = []
        ids = list(p["ids"]) if items else []
        items, p["ids"] = (items + got)[:MAX_ITEMS], ids + [str(len(ids) + 1)]
    elif name == "TaskUpdate":
        tid, st = str(inp.get("taskId") or inp.get("task_id") or ""), STATUS.get(str(inp.get("status") or "").lower())
        if tid not in p["ids"] or p["ids"].index(tid) >= len(items):
            return prev
        it = items[p["ids"].index(tid)]
        it["st"] = st or it["st"]
        if inp.get("subject"):
            it["text"] = _clean(inp["subject"], MAX_LABEL)
    else:
        raw = inp.get("todos") if name == "TodoWrite" else inp.get("items") or inp.get("tasks")
        if raw is not None:
            items = _items(raw)
            p["ids"] = []
        elif inp.get("advance"):
            cur = next((i for i, x in enumerate(items) if x["st"] == "doing"), None)
            if cur is None:
                cur = next((i for i, x in enumerate(items) if x["st"] == "todo"), None)
            if cur is None:
                return prev
            items[cur]["st"] = "done"
            nxt = next((x for x in items if x["st"] == "todo"), None)
            if nxt:
                nxt["st"] = "doing"
        if raw is not None and not prev_same(prev, items):
            p["text"] = p["title"] = ""   # une tout autre liste : l'ancien titre et l'ancien plan rédigé ne la décrivent plus
        if inp.get("plan"):
            p["text"] = redact.redact(str(inp["plan"]))[:MAX_TEXT]
    if inp.get("title"):
        p["title"] = _clean(inp["title"], 120)
    elif name == "ExitPlanMode" or (p["text"] and not p["title"]):
        m = re.search(r"(?m)^#{1,3}\s+(.+)$", p["text"])
        p["title"] = _clean(m.group(1), 120) if m else ""
    p["items"] = items
    if not items and not p["text"]:
        return None
    p["ts"] = ts or common.iso()
    return p


def prev_same(prev, items):
    """La nouvelle liste prolonge-t-elle l'ancienne (au moins une tâche en commun) ?"""
    old = {x["text"] for x in (prev or {}).get("items") or []}
    return bool(old) and any(x["text"] in old for x in items)


def from_message(prev, message, ts=None, before=None):
    """État après un message de Claude relu dans la conversation. before (dictionnaire) : reçoit l'état d'avant chaque appel."""
    for b in message.get("content") or [] if isinstance(message.get("content"), list) else []:
        if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") in NAMES:
            if before is not None and b.get("id"):
                before[b["id"]] = prev
                if len(before) > 80:
                    before.pop(next(iter(before)))
            prev = reduce(prev, b["name"], b.get("input"), ts)
    return prev


def public(p):
    """Ce que reçoit l'application."""
    if not p:
        return None
    return {"title": p.get("title") or "", "items": p.get("items") or [], "written": bool(p.get("text")), "ts": p.get("ts"), **counts(p)}


def counts(p):
    its = [x for x in (p or {}).get("items") or [] if x["st"] != "skip"]
    return {"done": sum(x["st"] == "done" for x in its), "total": len(its)}


def _epoch(ts):
    try:
        return datetime.datetime.fromisoformat(str(ts).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0


def live(run, name, inp, tool_id=None):
    """Appel d'outil vu dans un tour en cours : rend l'événement pour l'application, ou None."""
    from remote.server import sessions
    prev = run.meta.get("plan")
    if prev is None and run.session_id and "plan" not in run.meta:   # « tâche suivante » d'une liste écrite au tour d'avant
        try:
            prev = sessions.plan_of(run.session_id, cached=not ((inp or {}).get("advance") or name in ("TaskCreate", "TaskUpdate")), before=tool_id)
        except Exception:
            prev = None
    new = reduce(prev, name, inp)
    if new is prev:
        return None
    run.meta["plan"] = new
    art = sync(run.session_id, new, run.meta.get("cwd"))
    return {"t": "plan", "plan": public(new), **({"artifact": art} if art else {})}


# ------------------------------------------------------------------ la page dans les artefacts
WORDS = {"fr": ("Plan de travail", "{d} sur {n} faites", "En cours", "Fait", "À faire", "Abandonné", "Le plan rédigé", "Aucune tâche pour le moment.", "Mis à jour le"),
         "en": ("Work plan", "{d} of {n} done", "In progress", "Done", "To do", "Dropped", "The written plan", "No task yet.", "Updated on"),
         "es": ("Plan de trabajo", "{d} de {n} hechas", "En curso", "Hecho", "Por hacer", "Abandonado", "El plan redactado", "Ninguna tarea por ahora.", "Actualizado el")}
CSS = """:root{color-scheme:light dark;--bg:#fbf8f3;--ink:#221d18;--soft:#6e655b;--line:#e6ddd0;--card:#fff;--acc:#c15f3c;--ok:#3d7a55}
@media(prefers-color-scheme:dark){:root{--bg:#1b1815;--ink:#f1ebe3;--soft:#a89d90;--line:#37312b;--card:#24201c;--acc:#e08a67;--ok:#7dbb95}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,"Segoe UI",sans-serif}
main{max-width:44rem;margin:0 auto;padding:1.6rem 1.1rem 3rem}h1{font-size:1.55rem;line-height:1.2;margin:0 0 .3rem;text-wrap:balance}
.meta{color:var(--soft);font-size:.9rem;margin:0 0 1rem;font-variant-numeric:tabular-nums}.bar{height:8px;border-radius:9px;background:var(--line);overflow:hidden;margin:0 0 1.2rem}
.bar i{display:block;height:100%;background:var(--ok);border-radius:9px}ol.t{list-style:none;margin:0 0 1.6rem;padding:0;display:grid;gap:.5rem}
ol.t li{display:grid;grid-template-columns:1.5rem 1fr;gap:.7rem;align-items:start;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:.75rem .9rem}
ol.t .b{width:1.35rem;height:1.35rem;border-radius:50%;border:2px solid var(--line);display:grid;place-items:center;font-size:.8rem;margin-top:.08rem}
ol.t small{display:block;color:var(--soft)}li.done .b{background:var(--ok);border-color:var(--ok);color:#fff}li.done p,li.skip p{color:var(--soft)}li.skip p{text-decoration:line-through}
li.doing{border-color:var(--acc)}li.doing .b{border-color:var(--acc);border-right-color:transparent}li.doing small{color:var(--acc);font-weight:600}li p{margin:0;overflow-wrap:break-word}
.plan{border-top:1px solid var(--line);padding-top:1.2rem}pre{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:.8rem;overflow:auto}code{font-family:ui-monospace,Consolas,monospace;font-size:.9em}"""


def page(p, lang="fr"):
    """La liste (et le plan rédigé) en page autonome, claire ou sombre selon l'appareil."""
    from remote.server import pages
    w = WORDS.get(lang) or WORDS["fr"]
    c = counts(p)
    esc = html.escape
    title = p.get("title") or w[0]
    rows = "".join(f"<li class=\"{x['st']}\"><span class=\"b\" aria-hidden=\"true\">{'✓' if x['st'] == 'done' else '–' if x['st'] == 'skip' else ''}</span><p>{esc(x['text'])}"
                   f"<small>{w[{'doing': 2, 'done': 3, 'todo': 4, 'skip': 5}[x['st']]]}</small></p></li>" for x in p.get("items") or [])
    when = datetime.datetime.fromtimestamp(_epoch(p.get("ts")) or datetime.datetime.now().timestamp())
    prog = w[1].format(d=c["done"], n=c["total"]) + " · " if c["total"] else ""
    body = (f"<main><h1>{esc(title)}</h1><p class=\"meta\">{prog}{w[8]} {when:%d/%m/%Y, %H:%M}</p>"
            + (f"<div class=\"bar\"><i style=\"width:{round(100 * c['done'] / c['total'])}%\"></i></div><ol class=\"t\">{rows}</ol>" if c["total"] else "" if p.get("text") else f"<p>{w[7]}</p>")
            + (f"<section class=\"plan\">{'<h2>' + w[6] + '</h2>' if c['total'] else ''}{pages.markdown(p['text'])}</section>" if p.get("text") else "") + "</main>")
    return (f"<!doctype html><html lang=\"{lang if lang in WORDS else 'fr'}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            f"<title>{esc(title)}</title><style>{CSS}{pages.TABLE}</style></head><body>{body}</body></html>")


def _links():
    return common.load_json(common.state("plans.json"), None) or {}


def sync(session, p, cwd=None, lang=None, force=False):
    """Met à jour la page de cette conversation si elle existe ; la crée si on la demande ou si Claude a rédigé un plan. Rend son identifiant."""
    if not session or not p:
        return None
    from remote.server import artifacts
    with _lock:
        links = _links()
        cur = links.get(session) or {}
        if not force and not cur.get("art") and not p.get("text"):
            return None
        lang = lang or cur.get("lang") or "fr"
        try:
            aid = artifacts.put(cur.get("art"), (p.get("title") or WORDS[lang if lang in WORDS else "fr"][0])[:120], page(p, lang), session=session, cwd=cwd, revive=force)
        except Exception as e:
            from remote.server import logs
            logs.exc("plan en artefact", e)
            return None
        if not aid:
            return None   # Monsieur a retiré cette page : on ne la remet pas sans qu'il la demande
        if cur != {"art": aid, "lang": lang}:
            links[session] = {"art": aid, "lang": lang}
            for k in list(links)[:-400]:
                links.pop(k)
            common.save_json(common.state("plans.json"), links)
        return aid


def open_page(session, lang="fr"):
    """Bouton « Ouvrir dans les artefacts »."""
    from remote.server import artifacts, sessions, runs
    r = runs.running_for(session)
    p = (r.meta.get("plan") if r else None) or sessions.plan_of(session)
    if not p:
        raise KeyError("pas de liste de tâches dans cette conversation")
    f = sessions.find_file(session)
    aid = sync(session, p, (r.meta.get("cwd") if r else None) or (sessions._meta(f).get("cwd") if f else None), lang if lang in WORDS else "fr", force=True)
    if not aid:
        raise ValueError("la page n'a pas pu être écrite")
    return artifacts.one(aid)
