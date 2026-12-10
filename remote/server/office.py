"""Lecture de documents Word, Excel et PowerPoint (2.19), avec la seule bibliothèque standard.

On ne renvoie jamais de HTML : des blocs de texte et des tableaux, que l'application échappe elle-même.
Un fichier Office est une archive : tailles bornées, aucune DTD acceptée (bombes XML), rien n'est extrait sur le disque."""
import datetime, posixpath, re, zipfile
import xml.etree.ElementTree as ET

KINDS = {".docx": "docx", ".docm": "docx", ".xlsx": "xlsx", ".xlsm": "xlsx", ".pptx": "pptx", ".pptm": "pptx"}
MAX_FILE = 40 * 1048576
MAX_PART = 30 * 1048576
MAX_BLOCKS, MAX_ROWS, MAX_COLS, MAX_SHEETS, MAX_SLIDES = 1500, 400, 40, 20, 150

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


def _xml(z, name):
    info = z.getinfo(name)
    if info.file_size > MAX_PART:
        raise ValueError("document trop gros pour un aperçu")
    with z.open(info) as f:
        data = f.read(MAX_PART + 1)
    if len(data) > MAX_PART:
        raise ValueError("document trop gros pour un aperçu")
    head = data[:4096]
    if b"<!DOCTYPE" in head or b"<!ENTITY" in data or head[:2] in (b"\xff\xfe", b"\xfe\xff"):
        raise ValueError("document refusé : contenu inhabituel")
    return ET.fromstring(data)


def _rels(z, part):
    """{identifiant: chemin de la pièce} pour une pièce de l'archive."""
    folder, name = posixpath.split(part)
    rp = posixpath.join(folder, "_rels", name + ".rels")
    if rp not in z.namelist():
        return {}
    out = {}
    for r in _xml(z, rp):
        target = r.get("Target") or ""
        if r.get("TargetMode") == "External":
            continue
        out[r.get("Id")] = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join(folder, target))
    return out


# ------------------------------------------------------------------ Word
def _runs(p):
    out = []
    for r in p.iter(W + "r"):
        text = ""
        for c in r:
            if c.tag == W + "t":
                text += c.text or ""
            elif c.tag == W + "tab":
                text += "\t"
            elif c.tag in (W + "br", W + "cr"):
                text += "\n"
        if not text:
            continue
        pr = r.find(W + "rPr")
        style = ""
        if pr is not None:
            for tag, key in (("b", "b"), ("i", "i")):
                e = pr.find(W + tag)
                if e is not None and e.get(W + "val") not in ("0", "false", "none"):
                    style += key
        if out and out[-1][1] == style:
            out[-1][0] += text
        else:
            out.append([text, style])
    return out


def _docx(z):
    body = _xml(z, "word/document.xml").find(W + "body")
    blocks = []
    for e in body if body is not None else []:
        if len(blocks) >= MAX_BLOCKS:
            return {"blocks": blocks, "truncated": True}
        if e.tag == W + "p":
            runs = _runs(e)
            if not runs:
                continue
            st = e.find(f"{W}pPr/{W}pStyle")
            name = (st.get(W + "val") if st is not None else "") or ""
            level = re.match(r"(?:Heading|Titre)(\d)", name)
            if name in ("Title", "Titre"):
                blocks.append({"t": "h", "level": 1, "runs": runs})
            elif level:
                blocks.append({"t": "h", "level": min(4, int(level.group(1)) + 1), "runs": runs})
            elif e.find(f"{W}pPr/{W}numPr") is not None:
                blocks.append({"t": "li", "runs": runs})
            else:
                blocks.append({"t": "p", "runs": runs})
        elif e.tag == W + "tbl":
            rows = []
            for tr in e.findall(W + "tr")[:MAX_ROWS]:
                rows.append([" ".join("".join(t for t, _ in _runs(p)) for p in tc.findall(W + "p")).strip() for tc in tr.findall(W + "tc")[:MAX_COLS]])
            blocks.append({"t": "table", "rows": rows})
    return {"blocks": blocks, "truncated": False}


# ------------------------------------------------------------------ Excel
def _col(ref):
    n = 0
    for ch in re.match(r"[A-Z]*", ref or "").group(0):
        n = n * 26 + ord(ch) - 64
    return n - 1


def _date_styles(z):
    if "xl/styles.xml" not in z.namelist():
        return set()
    root = _xml(z, "xl/styles.xml")
    custom = {int(f.get("numFmtId")): f.get("formatCode") or "" for f in root.iter(S + "numFmt")}
    out, xfs = set(), root.find(S + "cellXfs")
    for i, xf in enumerate(xfs if xfs is not None else []):
        n = int(xf.get("numFmtId") or 0)
        code = re.sub(r'"[^"]*"|\[[^\]]*\]', "", custom.get(n, "")).lower()
        if 14 <= n <= 22 or 45 <= n <= 47 or re.search(r"[dy]|h:|:s", code):
            out.add(i)
    return out


def _number(v, is_date):
    try:
        x = float(v)
    except ValueError:
        return v
    if is_date and 0 <= x < 2958466:
        d = datetime.datetime(1899, 12, 30) + datetime.timedelta(days=x)
        if x < 1:
            return d.strftime("%H:%M")
        return d.strftime("%d/%m/%Y" if x == int(x) else "%d/%m/%Y %H:%M")
    if x == int(x) and abs(x) < 1e15:
        return str(int(x))
    return repr(round(x, 10)).replace(".", ",")


def _xlsx(z):
    names = z.namelist()
    shared = []
    if "xl/sharedStrings.xml" in names:
        for si in _xml(z, "xl/sharedStrings.xml").findall(S + "si"):
            shared.append("".join(t.text or "" for t in si.iter(S + "t")))
    dates, rels = _date_styles(z), _rels(z, "xl/workbook.xml")
    sheets, truncated = [], False
    for sh in list(_xml(z, "xl/workbook.xml").iter(S + "sheet"))[:MAX_SHEETS]:
        part = rels.get(sh.get(R + "id"))
        if not part or part not in names:
            continue
        rows, cut = [], False
        for row in _xml(z, part).iter(S + "row"):
            if len(rows) >= MAX_ROWS:
                cut = True
                break
            cells = []
            for c in row.findall(S + "c"):
                i = _col(c.get("r")) if c.get("r") else len(cells)
                if i >= MAX_COLS:
                    cut = True
                    break
                cells += [""] * (i - len(cells))
                kind, v = c.get("t"), c.findtext(S + "v")
                if kind == "s" and v is not None:
                    value = shared[int(v)] if int(v) < len(shared) else ""
                elif kind == "inlineStr":
                    value = "".join(t.text or "" for t in c.iter(S + "t"))
                elif kind == "b":
                    value = "VRAI" if v == "1" else "FAUX"
                elif kind in ("str", "e"):
                    value = v or ""
                else:
                    value = "" if v is None else _number(v, int(c.get("s") or 0) in dates)
                cells.append(value[:2000])
            n = int(row.get("r") or len(rows) + 1)
            if any(cells):
                rows.append({"n": n, "cells": cells})
        sheets.append({"name": sh.get("name") or "Feuille", "rows": rows, "truncated": cut})
        truncated = truncated or cut
    return {"sheets": sheets, "truncated": truncated}


# ------------------------------------------------------------------ PowerPoint
def _paras(root):
    return [t for t in ("".join(x.text or "" for x in p.iter(A + "t")).strip() for p in root.iter(A + "p")) if t]


def _pptx(z):
    names, rels = z.namelist(), _rels(z, "ppt/presentation.xml")
    slides = []
    ids = [s.get(R + "id") for s in _xml(z, "ppt/presentation.xml").iter(P + "sldId")]
    for rid in ids[:MAX_SLIDES]:
        part = rels.get(rid)
        if not part or part not in names:
            continue
        root = _xml(z, part)
        title, body = "", []
        for sp in root.iter(P + "sp"):
            ph = sp.find(f"{P}nvSpPr/{P}nvPr/{P}ph")
            texts = _paras(sp)
            if ph is not None and ph.get("type") in ("title", "ctrTitle") and not title:
                title = " ".join(texts)
            else:
                body += texts
        for tbl in root.iter(A + "tbl"):
            for tr in tbl.findall(A + "tr"):
                body.append(" | ".join(" ".join(_paras(tc)) for tc in tr.findall(A + "tc")))
        notes = []
        for target in _rels(z, part).values():
            if "notesSlide" in target and target in names:
                notes = [t for t in _paras(_xml(z, target)) if not t.isdigit()]
        slides.append({"title": title, "body": body[:60], "notes": " ".join(notes)[:2000]})
    return {"slides": slides, "truncated": len(ids) > MAX_SLIDES}


def kind_of(path):
    return KINDS.get(posixpath.splitext(str(path).lower())[1])


def read(path):
    """Contenu d'un document. ValueError si le type n'est pas pris en charge ou si le fichier est abîmé."""
    kind = kind_of(path)
    if not kind:
        raise ValueError("type de document non pris en charge")
    try:
        if path.stat().st_size > MAX_FILE:
            raise ValueError("document trop gros pour un aperçu")
        with zipfile.ZipFile(path) as z:
            return {"kind": kind, **{"docx": _docx, "xlsx": _xlsx, "pptx": _pptx}[kind](z)}
    except (zipfile.BadZipFile, KeyError, ET.ParseError, IndexError, OSError, RuntimeError, NotImplementedError) as e:
        raise ValueError("document illisible (abîmé ou protégé par mot de passe)") from e


def text(path, limit=200_000):
    """Texte brut, pour la recherche globale."""
    try:
        d = read(path)
    except ValueError:
        return ""
    out = []
    if d["kind"] == "docx":
        for b in d["blocks"]:
            out.append(" | ".join(" ".join(r) for r in b["rows"]) if b["t"] == "table" else "".join(t for t, _ in b["runs"]))
    elif d["kind"] == "xlsx":
        for s in d["sheets"]:
            out.append(s["name"])
            out += [" | ".join(r["cells"]) for r in s["rows"]]
    else:
        for s in d["slides"]:
            out += [s["title"], *s["body"], s["notes"]]
    return "\n".join(x for x in out if x)[:limit]


def redacted(v):
    """Le même contenu, secrets masqués (comme l'aperçu des fichiers texte)."""
    from core import redact
    if isinstance(v, str):
        return redact.redact(v)
    if isinstance(v, list):
        return [redacted(x) for x in v]
    if isinstance(v, dict):
        return {k: redacted(x) for k, x in v.items()}
    return v
