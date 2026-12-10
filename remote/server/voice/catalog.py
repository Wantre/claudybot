"""Catalogue des modèles de voix gratuits (2.19.0). Tous viennent des publications officielles k2-fsa/sherpa-onnx sur
GitHub et tournent sur le PC, sur le processeur. `asset` est le nom publié (sans .tar.bz2) ; `family` reconnaît une
version plus récente du même modèle ; `type` dit au moteur comment le charger. Les voix Piper (des dizaines de langues)
ne sont pas listées ici : elles sont lues directement dans la liste publiée, donc les nouvelles apparaissent seules."""
import re

ENGINE_PACKAGE = "sherpa-onnx"
ENGINE_VERSION = "1.13.8"         # version essayée avec ce catalogue
ENGINE_SERIES = "1."              # la 2.x n'a plus la phonétique (Piper, Kitten, Kokoro muets) : jamais proposée
REPO = "k2-fsa/sherpa-onnx"
TAGS = {"tts": "tts-models", "stt": "asr-models"}

# 25 langues européennes de Parakeet v3
EU25 = "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk".split()
SUPERTONIC_LANGS = "en ko ja ar bg cs da de el es et fi fr hi hr hu id it lt lv nl pl pt ro ru sk sl sv tr uk vi".split()
MANY = ["*"]                      # multilingue (≈ 100 langues)


def _stt(id, name, type, asset, size, langs, lic, note="", family=None, rec=False, ram=None, **kw):
    return dict(id=id, kind="stt", name=name, type=type, asset=asset, size=size, langs=langs, license=lic, note=note,
                family=family or "^" + re.escape(asset) + "$", recommended=rec, ram=ram, **kw)


def _tts(id, name, type, asset, size, langs, lic, note="", family=None, rec=False, voices=None, **kw):
    return dict(id=id, kind="tts", name=name, type=type, asset=asset, size=size, langs=langs, license=lic, note=note,
                family=family or "^" + re.escape(asset) + "$", recommended=rec, voices=voices or [], **kw)


def _dated(prefix):
    return "^" + re.escape(prefix) + r"-\d{4}-\d{2}-\d{2}$"


def _supertonic_voices():
    return [{"id": i, "name": f"Voix féminine {i + 1}", "gender": "f"} for i in range(5)] + \
           [{"id": 5 + i, "name": f"Voix masculine {i + 1}", "gender": "m"} for i in range(5)]


# Voix de Kokoro v1.0 : l'indice est la position dans voices.bin (ordre publié par sherpa-onnx).
_KOKORO = ("af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky am_adam "
           "am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa bf_alice bf_emma bf_isabella bf_lily "
           "bm_daniel bm_fable bm_george bm_lewis ef_dora em_alex ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara "
           "im_nicola jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo pf_dora pm_alex pm_santa zf_xiaobei "
           "zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang").split()
_KOKORO_LANG = {"a": "en-US", "b": "en-GB", "e": "es-ES", "f": "fr-FR", "h": "hi-IN", "i": "it-IT", "j": "ja-JP", "p": "pt-BR", "z": "zh-CN"}


def _kokoro_voices():
    return [{"id": i, "name": v.split("_", 1)[1].title(), "gender": v[1], "lang": _KOKORO_LANG[v[0]]} for i, v in enumerate(_KOKORO)]


def _kitten_voices():
    n = ["Bella", "Jasper", "Luna", "Bruno", "Rosie", "Hugo", "Kiki", "Leo"]
    return [{"id": i, "name": x, "gender": "f" if i % 2 == 0 else "m", "lang": "en-US"} for i, x in enumerate(n)]


MODELS = [
    # ------------------------------------------------------------ écoute (reconnaissance)
    _stt("parakeet-v3", "Parakeet v3", "nemo_transducer", "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", 487_000_000, EU25,
         "CC-BY-4.0 (NVIDIA)", "25 langues, reconnaît la langue tout seul. Rapide et précis.", rec=True),
    _stt("whisper-turbo", "Whisper large v3 turbo", "whisper", "sherpa-onnx-whisper-turbo", 564_000_000, MANY, "MIT (OpenAI)",
         "Presque toutes les langues. Plus lent que Parakeet sur processeur."),
    _stt("whisper-base", "Whisper base", "whisper", "sherpa-onnx-whisper-base", 208_000_000, MANY, "MIT (OpenAI)", "Léger, précision moyenne."),
    _stt("whisper-tiny", "Whisper tiny", "whisper", "sherpa-onnx-whisper-tiny", 116_000_000, MANY, "MIT (OpenAI)", "Le plus petit Whisper."),
    _stt("whisper-small", "Whisper small", "whisper", "sherpa-onnx-whisper-small", 639_000_000, MANY, "MIT (OpenAI)", "Bon équilibre."),
    _stt("whisper-medium", "Whisper medium", "whisper", "sherpa-onnx-whisper-medium", 1_931_000_000, MANY, "MIT (OpenAI)", "Précis, lourd et lent."),
    _stt("whisper-large-v3", "Whisper large v3", "whisper", "sherpa-onnx-whisper-large-v3", 1_068_000_000, MANY, "MIT (OpenAI)", "Le plus précis des Whisper, très lent."),
    _stt("whisper-distil-35", "Distil-Whisper large v3.5", "whisper", "sherpa-onnx-whisper-distil-large-v3.5", 529_000_000, ["en"], "MIT", "Anglais seulement."),
    _stt("qwen3-asr", "Qwen3-ASR", "qwen3", "sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25", 879_000_000,
         "zh en yue ar de fr es pt id it ko ru th vi ja tr hi ms nl sv da fi pl cs fil fa el ro hu mk".split(), "Apache-2.0 (Qwen)",
         "30 langues.", family=_dated("sherpa-onnx-qwen3-asr-0.6B-int8")),
    _stt("parakeet-unified-en", "Parakeet Unified (anglais)", "nemo_transducer", "sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-non-streaming",
         501_000_000, ["en"], "NVIDIA Open Model License", "Anglais seulement, avec ponctuation."),
    _stt("parakeet-v2", "Parakeet v2 (anglais)", "nemo_transducer", "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8", 482_000_000, ["en"],
         "CC-BY-4.0 (NVIDIA)", "Anglais seulement."),
    _stt("canary-180m", "Canary 180M flash", "canary", "sherpa-onnx-nemo-canary-180m-flash-en-es-de-fr-int8", 154_000_000, ["en", "es", "de", "fr"],
         "CC-BY-4.0 (NVIDIA)", "Petit et rapide : anglais, espagnol, allemand, français."),
    _stt("sense-voice", "SenseVoice", "sense_voice", "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09", 166_000_000,
         ["zh", "en", "ja", "ko", "yue"], "FunASR Model License", "Chinois, anglais, japonais, coréen, cantonais.",
         family=_dated("sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8")),
    _stt("kroko-fr", "Kroko français", "online_transducer", "sherpa-onnx-streaming-zipformer-fr-kroko-2025-08-06", 57_000_000, ["fr"],
         "voir la fiche du modèle", "Très petit, français seulement.", family=_dated("sherpa-onnx-streaming-zipformer-fr-kroko")),
    *[_stt(f"moonshine-{s}-{l}", f"Moonshine {s} ({n})", "moonshine", f"sherpa-onnx-moonshine-{s}-{l}-quantized-2026-02-27", z, [l],
           "MIT (anglais) ; licence communautaire Moonshine pour les autres langues", f"{n.capitalize()} seulement, très rapide.",
           family=_dated(f"sherpa-onnx-moonshine-{s}-{l}-quantized"))
      for s, l, n, z in (("tiny", "en", "anglais", 30_000_000), ("base", "en", "anglais", 111_000_000), ("base", "es", "espagnol", 51_000_000),
                         ("base", "ar", "arabe", 119_000_000), ("base", "ja", "japonais", 104_000_000), ("base", "zh", "chinois", 100_000_000),
                         ("base", "vi", "vietnamien", 107_000_000), ("base", "uk", "ukrainien", 111_000_000), ("tiny", "ko", "coréen", 49_000_000))],

    # ------------------------------------------------------------ parole (synthèse)
    _tts("supertonic-3", "Supertonic 3", "supertonic", "sherpa-onnx-supertonic-3-tts-int8-2026-05-11", 129_000_000, SUPERTONIC_LANGS,
         "OpenRAIL-M (Supertone)", "31 langues, 10 voix naturelles. La même famille que dans OpenBot.",
         family=_dated("sherpa-onnx-supertonic-3-tts-int8"), rec=True, voices=_supertonic_voices()),
    _tts("kokoro", "Kokoro", "kokoro", "kokoro-int8-multi-lang-v1_0", 132_000_000, ["en", "es", "fr", "hi", "it", "ja", "pt", "zh"],
         "Apache-2.0", "53 voix très naturelles, surtout en anglais (une seule en français).", voices=_kokoro_voices()),
    _tts("kitten-nano", "Kitten nano", "kitten", "kitten-nano-en-v0_8-int8", 31_000_000, ["en"], "Apache-2.0",
         "Anglais, tout petit, 8 voix.", voices=_kitten_voices()),
    _tts("pocket-tts", "Pocket TTS", "pocket", "sherpa-onnx-pocket-tts-int8-2026-01-26", 98_000_000, ["en"], "CC-BY-4.0 (Kyutai)",
         "Anglais, voix d'après un court enregistrement fourni avec le modèle.", family=_dated("sherpa-onnx-pocket-tts-int8")),
]

# familles surveillées pour annoncer un modèle plus récent qui n'est pas encore au catalogue
WATCH = [r"^sherpa-onnx-supertonic-(\d+)-tts-int8-", r"^sherpa-onnx-nemo-parakeet-tdt-0\.6b-v(\d+)-int8$", r"^kokoro-int8-multi-lang-v(\d+)_(\d+)$",
         r"^sherpa-onnx-qwen(\d+)-asr-", r"^sherpa-onnx-nemo-canary-"]
BASELINE_DATE = "2026-12-10"      # tout ce qui est publié après cette date et reconnu par WATCH est signalé

PIPER = re.compile(r"^vits-piper-([a-z]{2,3})_([A-Z]{2})-(.+)-(x_low|low|medium|high)$")
PIPER_SKIP = re.compile(r"-(int8|fp16)$")


def piper_entry(asset, size=0):
    """Une voix Piper publiée → une entrée du catalogue (None si ce n'en est pas une)."""
    if PIPER_SKIP.search(asset):
        return None
    m = PIPER.match(asset)
    if not m:
        return None
    lang, region, who, quality = m.groups()
    q = {"x_low": "très légère", "low": "légère", "medium": "moyenne", "high": "haute"}[quality]
    return _tts(f"piper-{lang}_{region}-{who}-{quality}".lower().replace("+", "-"), f"Piper · {who.replace('_', ' ').title()}", "vits", asset, size,
                [lang], "voir la fiche de la voix", f"Voix {lang}-{region}, qualité {q}.", voices=[{"id": 0, "name": who.replace("_", " ").title(), "lang": f"{lang}-{region}"}],
                region=region, quality=quality, piper=True)


def by_id(mid):
    for m in MODELS:
        if m["id"] == mid:
            return m
    return None
