(() => {
  const box = document.querySelector(".relais");
  if (box) {
    const T = JSON.parse(box.dataset.t), log = box.querySelector("ol"), card = box.querySelector(".carte");
    const first = card.innerHTML;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let run = 0;
    const line = (cls, text) => { const li = document.createElement("li"); li.className = cls; li.textContent = text; log.append(li); };
    const play = async (lines) => { const me = ++run; for (const [c, t] of lines) { if (!calm) await new Promise((r) => setTimeout(r, 520)); if (me !== run) return; line(c, t); } };
    const reset = () => { run++; log.textContent = ""; for (const [c, t] of T.start) line(c, t); card.innerHTML = first; };
    card.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      if (b.dataset.a === "again") return reset();
      const yes = b.dataset.a === "yes";
      card.innerHTML = "";
      const p = document.createElement("p"); p.className = "suite"; p.textContent = yes ? T.allowed : T.denied;
      const r = document.createElement("button"); r.type = "button"; r.dataset.a = "again"; r.textContent = T.again;
      card.append(p, r); r.focus({ preventScroll: true });
      play(yes ? T.yes : T.no);
    });
    reset();
  }
  for (const b of document.querySelectorAll(".commande button")) {
    b.addEventListener("click", async () => {
      const label = b.textContent;
      try { await navigator.clipboard.writeText(b.parentElement.querySelector("pre").textContent); b.textContent = b.dataset.ok; }
      catch { getSelection().selectAllChildren(b.parentElement.querySelector("pre")); }
      setTimeout(() => { b.textContent = label; }, 1600);
    });
  }
})();
