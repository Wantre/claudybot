"""Claude plans and the limits that really apply to each (verified 2026-12-09):
- support.claude.com/en/articles/11647753 (4 Nov 2026): paid plans have a 5-hour session limit and weekly limits;
  "Verified Ultra accounts don't have a five-hour limit"; some plans have a separate weekly Fable limit.
- 30 Oct 2026: Max 5x renamed Max ($100), Max 20x renamed Ultra ($200); Ultra weekly = 10x Pro, Max = 5x Pro (5 h and week).
- code.claude.com/docs/en/model-config: 1M context native on Fable, Sonnet 5+, Haiku 5.5, Opus 4.7+; Opus 4.6 [1m] included
  on Max/Ultra/Team/Enterprise, usage credits on Pro; Sonnet 4.6 [1m] needs usage credits on every plan; API: full access.
The CLI reports the plan in `claude auth status --json` (subscriptionType / planTier)."""

PLANS = {
    "pro":   {"label": "Pro", "price": "20 $/mois", "five_hour": True, "weekly": True, "fable_weekly": False, "x_pro": 1,
              "note": "Limite de session 5 h + limite hebdomadaire. Fable et Opus 4.6 [1m] via crédits d'usage."},
    "max":   {"label": "Max (ex-Max 5x)", "price": "100 $/mois", "five_hour": True, "weekly": True, "fable_weekly": True, "x_pro": 5,
              "note": "5× Pro toutes les 5 h et chaque semaine, + limite hebdo Fable séparée."},
    "ultra": {"label": "Ultra (ex-Max 20x)", "price": "200 $/mois", "five_hour": False, "weekly": True, "fable_weekly": True, "x_pro": 10,
              "note": "Compte vérifié : aucune limite 5 h, seulement l'hebdomadaire (10× Pro). Un compte récent non vérifié garde une limite 5 h temporaire."},
    "team":  {"label": "Team", "price": "par siège", "five_hour": True, "weekly": True, "fable_weekly": True, "x_pro": None,
              "note": "Limite 5 h + hebdomadaire selon le siège (Standard / Premium)."},
    "enterprise": {"label": "Enterprise", "price": "contrat", "five_hour": True, "weekly": True, "fable_weekly": True, "x_pro": None,
              "note": "Selon le contrat de l'organisation."},
    "api":   {"label": "API (Console)", "price": "à l'usage", "five_hour": False, "weekly": False, "fable_weekly": False, "x_pro": None,
              "note": "Pas de quota 5 h ni hebdo : chaque jeton est facturé. Seules les limites de débit de l'organisation s'appliquent."},
    "unknown": {"label": "Inconnu", "price": "", "five_hour": True, "weekly": True, "fable_weekly": False, "x_pro": None,
              "note": "Abonnement non détecté : choisissez-le dans les réglages du compte."},
}

def normalize(tier, auth_method=None):
    t = (tier or "").lower().replace("-", "_")
    if (auth_method or "").lower() in ("console", "api_key", "apikey") and not t:
        return "api"
    if "ultra" in t or "20x" in t or "max_20" in t:
        return "ultra"
    if "max" in t:
        return "max"
    for k in ("pro", "team", "enterprise"):
        if k in t:
            return k
    return "unknown"

def limits_view(plan, computed, five_hour_seen=False):
    """Keep only the limits that apply to this plan. `five_hour_seen`: a 5-hour limit was observed lately on an Ultra account
    (not verified yet) -> show it anyway, flagged."""
    p = PLANS.get(plan) or PLANS["unknown"]
    out = {"plan": plan, "plan_info": p, "now": computed.get("now"), "days": computed.get("days"), "by_model": computed.get("by_model"),
           "limit_hit": computed.get("limit_hit"), "note": computed.get("note"), "source": computed.get("source")}
    if p["five_hour"] or five_hour_seen:
        out["session"] = dict(computed.get("session") or {}, temporary=plan == "ultra")
    else:
        out["session"] = None
        out["session_note"] = "Pas de limite 5 h sur cet abonnement." if plan != "api" else "Facturation à l'usage : pas de limite 5 h."
    out["week"] = computed.get("week") if p["weekly"] else None
    out["opus_week"] = None   # Anthropic no longer has a separate Opus weekly cap (Dec 2026): weekly applies across models
    out["fable_week"] = {"applies": True, "note": "Limite hebdo Fable séparée (jusqu'à la moitié de l'hebdo)."} if p["fable_weekly"] else None
    return out
