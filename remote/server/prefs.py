"""Réglages de comportement choisis dans l'application (2.31), gardés sur ce PC : state/prefs.json. Aucun secret."""
import threading
from core import common

_lock = threading.Lock()
DEFAULTS = {
    "parallel_agents": "auto",   # auto : Claude lance des agents en parallèle quand le travail s'y prête ; ask : seulement si Monsieur le demande
}
CHOICES = {"parallel_agents": ("auto", "ask")}


def load():
    d = common.load_json(common.state("prefs.json"), {}) or {}
    return {k: d.get(k) if d.get(k) in CHOICES[k] else v for k, v in DEFAULTS.items()}


def save(patch):
    with _lock:
        d = load()
        for k, v in (patch or {}).items():
            if k not in CHOICES:
                continue
            if v not in CHOICES[k]:
                raise ValueError(f"valeur inconnue pour {k}")
            d[k] = v
        common.save_json(common.state("prefs.json"), d)
    return d
