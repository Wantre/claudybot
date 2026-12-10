"""Local HTML status page -> state/dashboard.html (served by the daemon on http://127.0.0.1:8790/)."""
import html, json
from . import common, routines, cron, budget, tasks

def _rows(items):
    return "".join("<tr>" + "".join(f"<td>{html.escape(str(c))}</td>" for c in it) + "</tr>" for it in items)

def write():
    d = common.load_json(common.state("daemon.json"), {}) or {}
    b = common.load_json(common.state("budget.json"), {}) or budget.refresh()
    peers = (common.load_json(common.state("peers.json"), {}) or {}).get("peers", {})
    now = common.now()
    rm = common.load_json(common.state("remote.json"), {}) or {}
    rcfg = common.config().get("remote", {})
    remote_txt = ("désactivé" if not rcfg.get("enabled") else
                  f"port {rm.get('port', rcfg.get('port', 8791))} · battement {rm.get('heartbeat', '—')[11:19] or '—'} · tours actifs {rm.get('active_runs', 0)}")
    rts = [(("ON" if r.get("enabled") else "off"), r["id"], r.get("schedule"), r.get("agent", "-"), r.get("machine", "any"),
            (cron.next_run(r["schedule"], now) or "").__str__()[:16] if r.get("enabled") else "") for r in routines.load_all()]
    runs = [(x.get("ts", "")[:16], x.get("routine"), "ok" if x.get("ok") else "ÉCHEC", x.get("model", ""), round(float(x.get("usd", 0) or 0), 3),
             (x.get("result") or x.get("error") or "")[:90]) for x in reversed(common.read_jsonl(common.state("runs.jsonl"), limit=15))]
    tk = [(t["id"], t["status"], t.get("agent") or "-", t["title"][:80]) for t in tasks.open_tasks()[:15]]
    reg = common.load_json(common.state("agents-registry.json"), []) or []
    ag = [(a["slug"], a.get("model"), a.get("effort", "-"), a.get("uses", 0)) for a in reg]
    css = ("body{font:14px system-ui;background:#0f1117;color:#e6e6e6;margin:24px}h1{font-size:20px}h2{font-size:15px;margin-top:22px;color:#8ec5ff}"
           "table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #2a2f3a;padding:4px 8px;text-align:left}"
           ".card{display:inline-block;background:#181c25;border-radius:10px;padding:10px 14px;margin:4px}")
    page = f"""<!doctype html><html lang=fr><meta charset=utf-8><meta http-equiv=refresh content=60><title>ClaudyBot</title><style>{css}</style>
<h1>ClaudyBot — {html.escape(d.get('host', '?'))} ({html.escape(d.get('role', '?'))})</h1>
<div class=card>Battement : {html.escape(d.get('heartbeat', '—'))}</div><div class=card>Version {html.escape(str(d.get('version', '?')))}</div>
<div class=card>Budget : {b.get('mode')} · jour {b.get('day_usd')}/{b.get('daily_cap')} $ · semaine {b.get('week_usd')}/{b.get('weekly_cap')} $</div>
<div class=card>Remote : {html.escape(remote_txt)}</div>
<div class=card>Pairs : {html.escape(', '.join(f'{k}: {v}' for k, v in peers.items()) or 'aucun')}</div>
<h2>Routines</h2><table><tr><th>État<th>Id<th>Horaire<th>Agent<th>Machine<th>Prochaine</tr>{_rows(rts)}</table>
<h2>Dernières exécutions</h2><table><tr><th>Heure<th>Routine<th>Résultat<th>Modèle<th>$<th>Extrait</tr>{_rows(runs)}</table>
<h2>Tâches ouvertes</h2><table><tr><th>Id<th>État<th>Agent<th>Titre</tr>{_rows(tk)}</table>
<h2>Agents</h2><table><tr><th>Agent<th>Modèle<th>Effort<th>Utilisations</tr>{_rows(ag)}</table>
</html>"""
    common.state("dashboard.html").write_text(page, encoding="utf-8")
    return common.state("dashboard.html")

if __name__ == "__main__":
    print(write())
