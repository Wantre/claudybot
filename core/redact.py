"""Secret / PII detection and redaction. Used by guard hook, importer, memory, selftest."""
import re, sys, pathlib

PATTERNS = [
    ("private_key", r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    ("anthropic_key", r"sk-ant-[A-Za-z0-9_\-]{20,}"),
    ("openai_key", r"\bsk-(?:proj-)?[A-Za-z0-9_\-]{32,}"),
    ("stripe_key", r"\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}"),
    ("stripe_acct", r"\bacct_[A-Za-z0-9]{16}\b"),
    ("github_token", r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}"),
    ("slack_token", r"\bxox[abprs]-[A-Za-z0-9\-]{10,}"),
    ("aws_key", r"\bAKIA[0-9A-Z]{16}\b"),
    ("google_key", r"\bAIza[0-9A-Za-z_\-]{35}\b"),
    ("discord_token", r"\b[MN][A-Za-z\d]{23,27}\.[\w\-]{6}\.[\w\-]{27,40}\b"),
    ("jwt", r"\beyJ[A-Za-z0-9_\-]{10,}\.eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}"),
    ("assigned_secret", r"(?i)\b(?:api[_-]?key|secret|password|passwd|token|bearer)\b[\"']?\s*[:=]\s*[\"'][^\"'\s]{16,}[\"']"),
    ("iban", r"\bFR\d{2}[ ]?(?:\d{4}[ ]?){5}\d{3}\b"),
    ("card", r"\b(?:\d{4}[ \-]){3}\d{4}\b"),
    ("email", r"\b[A-Za-z0-9._%+\-]+@(?!example\.(?:com|org|net)\b)[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}\b"),
    ("phone_fr", r"(?<![\w.])(?:\+33|0033)[ .]?[1-9](?:[ .\-]?\d{2}){4}(?!\d)|(?<![\w.\-])0[67](?:[ .\-]?\d{2}){4}(?!\d)"),
    ("phone_e164", r"(?<![\w.])\+\d{11,14}(?!\d)"),
    ("street_address", r"(?i)\b\d{1,4}\s?(?:bis|ter|[a-h])?,?\s(?:rue|avenue|boulevard|bd|chemin|all[ée]e|impasse|route)\s(?:de\s(?:la\s)?|du\s|des\s)?[A-ZÉÈ][\w'\-]+"),
]
COMPILED = [(n, re.compile(rx)) for n, rx in PATTERNS]
SECRET_KINDS = {"private_key", "anthropic_key", "openai_key", "stripe_key", "github_token",
                "slack_token", "aws_key", "google_key", "discord_token", "jwt", "assigned_secret", "iban", "card"}

def find(text: str, kinds=None):
    hits = []
    for name, rx in COMPILED:
        if kinds and name not in kinds:
            continue
        for m in rx.finditer(text):
            hits.append((name, m.start(), m.group(0)))
    return hits

def redact(text: str, kinds=None) -> str:
    for name, rx in COMPILED:
        if kinds and name not in kinds:
            continue
        text = rx.sub(f"<{name}-masqué>", text)
    return text

def has_secret(text: str) -> bool:
    return bool(find(text, SECRET_KINDS))

if __name__ == "__main__":
    # usage: python -m core.redact scan <dir>
    if len(sys.argv) >= 3 and sys.argv[1] == "scan":
        n = 0
        for f in pathlib.Path(sys.argv[2]).rglob("*"):
            if f.is_file() and f.stat().st_size < 2_000_000:
                try:
                    t = f.read_text(encoding="utf-8")
                except Exception:
                    continue
                for kind, _, val in find(t):
                    n += 1
                    print(f"{f}: {kind}: {val[:6]}…")
        print(f"{n} occurrence(s)")
        sys.exit(1 if n else 0)
