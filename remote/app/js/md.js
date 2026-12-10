// Markdown sûr (tout est échappé puis balisé), coloration légère, rendu de diff.
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const KW = /\b(const|let|var|function|return|if|else|for|while|import|from|export|async|await|class|new|try|catch|finally|def|elif|in|not|and|or|None|True|False|null|undefined|true|false|this|self|lambda|with|as|yield|throw|raise|pass|switch|case|break|continue|echo|fi|then|do|done|sudo|npm|git|cd)\b/;
const TOK = /(\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_]\w*\b)/g;
export function highlight(code, lang = "") {
  if (/^(text|txt|plain|)$/.test(lang) && !/[{};=()]/.test(code)) return esc(code);
  const hashComment = /^(py|python|sh|bash|shell|zsh|yaml|yml|toml|ps1|powershell|rb)$/.test(lang);
  let out = "", last = 0;
  code.replace(TOK, (m, com, str, num, word, idx) => {
    out += esc(code.slice(last, idx)); last = idx + m.length;
    if (com && (com.startsWith("#") ? hashComment : true)) out += `<span class="tk-c">${esc(m)}</span>`;
    else if (com) out += esc(m);
    else if (str) out += `<span class="tk-s">${esc(m)}</span>`;
    else if (num) out += `<span class="tk-n">${esc(m)}</span>`;
    else if (word && KW.test(word) && KW.exec(word)[0] === word) out += `<span class="tk-k">${esc(m)}</span>`;
    else out += esc(m);
    return m;
  });
  return out + esc(code.slice(last));
}

function inline(s) {
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
}

// 2.20 : ces blocs s'ouvrent en aperçu (artifacts.js)
const artKind = (lang, code) => (/^x?html?$/.test(lang) ? "html" : lang === "svg" || (lang === "xml" && /^\s*<svg[\s>]/.test(code)) ? "svg" : /^(md|markdown)$/.test(lang) ? "md" : "");
export function codeBlock(code, lang = "") {
  const body = lang === "diff" ? diffLines(code) : highlight(code, lang);
  const art = artKind(lang, code);
  return `<figure class="code"><figcaption><span>${esc(lang || "code")}</span>` + (art ? `<button class="copy art-open" type="button" data-art="${art}" aria-label="Voir l'aperçu">` +
    `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg><span>Aperçu</span></button>` : "") +
    `<button class="copy" type="button" data-copy aria-label="Copier le code">` +
    `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>` +
    `<span>Copier</span></button></figcaption><pre tabindex="0"><code>${body}</code></pre></figure>`;
}
function diffLines(code) {
  return code.split("\n").map((l) => {
    const c = l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : "same";
    return `<span class="dl ${c}">${esc(l) || " "}</span>`;
  }).join("");
}

export function md(src) {
  const lines = String(src || "").replace(/\r/g, "").split("\n");
  let html = "", i = 0;
  const para = [];
  const flush = () => { if (para.length) { html += `<p>${inline(para.join(" "))}</p>`; para.length = 0; } };
  while (i < lines.length) {
    const l = lines[i];
    let m;
    if ((m = l.match(/^```\s*([\w+-]*)/))) {
      flush(); const lang = m[1].toLowerCase(); const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      const closed = i < lines.length; i++;
      if (lang === "cbui" || lang === "cb-ui") {   // affichage riche (carte, trajet, produits…) : rendu par richui.js
        html += closed ? `<div class="cbui" data-j="${esc(buf.join("\n"))}"></div>` : `<div class="cbui-wait" role="status">Préparation de l'affichage…</div>`;
        continue;
      }
      html += codeBlock(buf.join("\n"), lang); continue;
    }
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { flush(); const n = Math.min(4, m[1].length + 2); html += `<h${n}>${inline(m[2])}</h${n}>`; i++; continue; }
    if (/^\s*([-*_])\s*\1\s*\1\s*$/.test(l)) { flush(); html += "<hr>"; i++; continue; }
    if (/^>\s?/.test(l)) { flush(); const b = []; while (i < lines.length && /^>\s?/.test(lines[i])) b.push(lines[i++].replace(/^>\s?/, "")); html += `<blockquote>${md(b.join("\n"))}</blockquote>`; continue; }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      flush(); const ordered = /^\s*\d/.test(l); const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        let it = lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, "");
        const task = it.match(/^\[([ xX])\]\s+/);
        if (task) it = `<span class="task-box${task[1] !== " " ? " on" : ""}" aria-hidden="true"></span>` + inline(it.slice(task[0].length));
        else it = inline(it);
        items.push(`<li>${it}</li>`);
      }
      html += ordered ? `<ol>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`; continue;
    }
    if (/^\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      flush(); const row = (r) => r.trim().slice(1, -1).split("|").map((c) => inline(c.trim()));
      const head = row(l); i += 2; const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(row(lines[i++]));
      html += `<div class="table-wrap" tabindex="0"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      continue;
    }
    if (!l.trim()) { flush(); i++; continue; }
    para.push(l); i++;
  }
  flush();
  return html;
}

// Diff ligne à ligne (LCS) pour les outils Edit/MultiEdit/Write.
export function diffHTML(oldS = "", newS = "", file = "") {
  const a = String(oldS).split("\n"), b = String(newS).split("\n");
  const n = a.length, m = b.length;
  if (n * m > 40000) return `<div class="diff">${b.map((x) => `<span class="dl add">+ ${esc(x)}</span>`).join("")}</div>`;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0, add = 0, del = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { out.push(["same", a[i]]); i++; j++; }
    else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) { out.push(["del", a[i++]]); del++; }
    else { out.push(["add", b[j++]]); add++; }
  }
  const sign = { add: "+", del: "−", same: " " };
  return `<div class="diff" role="group" aria-label="Différences${file ? " pour " + esc(file) : ""}">` +
    `<div class="diff-head"><span class="mono">${esc(file)}</span><span class="diff-stat"><b class="plus">+${add}</b> <b class="minus">−${del}</b></span></div>` +
    `<pre tabindex="0"><code>${out.map(([c, t]) => `<span class="dl ${c}"><i aria-hidden="true">${sign[c]}</i>${esc(t) || " "}</span>`).join("")}</code></pre></div>`;
}
