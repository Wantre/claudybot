// Minimal engine test client (vanilla). See remote/server/API.md.
const $ = (id) => document.getElementById(id);
const pcq = () => ($("pc").value && !$("pc").selectedOptions[0].dataset.self ? `pc=${encodeURIComponent($("pc").value)}` : "");
const url = (p, extra = "") => { const q = [pcq(), extra].filter(Boolean).join("&"); return p + (q ? (p.includes("?") ? "&" : "?") + q : ""); };
async function api(p, body) {
  const r = await fetch(p, { method: body ? "POST" : "GET", headers: { "X-CBR": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j;
}
const log = (t) => { $("out").textContent += t; };
let run = null, es = null;
async function boot() {
  const me = await api("/api/me");
  if (!me.authed) return;
  $("login").hidden = true; $("main").hidden = false;
  const pcs = await api("/api/pcs");
  $("pc").replaceChildren(...pcs.pcs.map((p) => { const o = new Option(p.name, p.name); if (p.self) o.dataset.self = "1"; return o; }));
  const ag = await api("/api/agents");
  $("model").replaceChildren(...ag.models.map((m) => new Option(m.label, m.id)));
  ag.efforts.forEach((e) => $("effort").append(new Option(e, e)));
  ag.agents.forEach((a) => $("agent").append(new Option(a.name, a.slug)));
  list();
}
async function list() {
  const q = $("q").value.trim();
  const d = await api(url("/api/sessions", q ? `q=${encodeURIComponent(q)}` : ""));
  $("sessions").replaceChildren(...d.sessions.map((s) => {
    const li = document.createElement("li"); li.textContent = `${s.title} — ${s.project} — ${s.updated}${s.read_only ? " (lecture seule)" : ""}`;
    li.onclick = async () => { $("sid").value = s.id; $("cwd").value = s.cwd || ""; const h = await api(url(`/api/session/${s.id}`));
      $("out").textContent = h.items.map((i) => `[${i.role}/${i.kind}] ${i.text}`).join("\n\n") + "\n\n"; };
    return li;
  }));
}
async function send() {
  const b = { message: $("msg").value, model: $("model").value, effort: $("effort").value || undefined, agent: $("agent").value || undefined, fork: $("fork").checked };
  if ($("sid").value) b.session_id = $("sid").value; else b.cwd = $("cwd").value;
  const r = await api(url("/api/chat"), b); run = r.run; log(`\n> ${b.message}\n[${r.model}${r.effort ? " · " + r.effort : ""}]\n`);
  es = new EventSource(url(`/api/runs/${run}/events`));
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.t === "delta") log(e.text);
    else if (e.t === "tool") log(`\n[outil ${e.name}] ${e.input}\n`);
    else if (e.t === "tool_result") log(`\n[résultat] ${e.text}\n`);
    else if (e.t === "perm") {
      const d = document.createElement("div"); d.className = "perm"; d.textContent = `Permission : ${e.tool} ${e.input} `;
      for (const k of ["allow", "deny"]) { const bt = document.createElement("button"); bt.textContent = k === "allow" ? "Autoriser" : "Refuser";
        bt.onclick = () => { api(url(`/api/permissions/${e.id}`), { decision: k }); d.remove(); }; d.append(bt); }
      $("out").after(d);
    } else if (e.t === "done") { log(`\n[fin ${e.cancelled ? "annulé" : e.is_error ? "erreur" : "ok"} · session ${e.session_id}]\n`); if (e.session_id) $("sid").value = e.session_id; es.close(); }
  };
}
$("go").onclick = async () => { try { await api("/api/login", { pin: $("pin").value }); boot(); } catch (e) { alert(e.message); } };
$("refresh").onclick = list; $("send").onclick = () => send().catch((e) => log(`\nErreur : ${e.message}\n`));
$("stop").onclick = () => run && api(url(`/api/runs/${run}/cancel`), {});
$("pc").onchange = list;
boot().catch(() => {});
