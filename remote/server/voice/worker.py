"""Processus du moteur vocal : une demande JSON par ligne sur l'entrée, une réponse JSON par ligne sur la sortie.
Lancé par hub.py avec PYTHONPATH sur le dossier du moteur. Garde en mémoire le dernier modèle d'écoute et de parole."""
import os, sys, json, wave, array, pathlib

OUT = os.fdopen(os.dup(1), "w", encoding="utf-8")   # la sortie de protocole ; ce qu'impriment les bibliothèques part au journal
os.dup2(2, 1)
if sys.path and pathlib.Path(sys.path[0]).name == "voice":
    sys.path.pop(0)                                 # pas d'import accidentel d'un module voisin

import sherpa_onnx as so

THREADS = max(2, min(8, (os.cpu_count() or 4) // 2))
CACHE = {}


def one(d, *patterns):
    """Le premier fichier qui correspond ; la version compressée (int8) passe devant."""
    for pat in patterns:
        found = sorted(d.glob(pat), key=lambda f: (".int8" not in f.name, len(f.name)))
        if found:
            return str(found[0])
    raise RuntimeError(f"fichier absent du modèle : {patterns[0]}")


ESPEAK = {"en": "en-us", "fr": "fr", "es": "es", "it": "it", "pt": "pt-br", "hi": "hi", "ja": "ja", "zh": ""}


def make_tts(kind, d, lang=""):
    c = so.OfflineTtsModelConfig(num_threads=THREADS, provider="cpu")
    if kind == "supertonic":
        c.supertonic = so.OfflineTtsSupertonicModelConfig(one(d, "duration_predictor*.onnx"), one(d, "text_encoder*.onnx"), one(d, "vector_estimator*.onnx"),
                                                          one(d, "vocoder*.onnx"), one(d, "tts.json"), one(d, "unicode_indexer.bin"), one(d, "voice.bin"))
    elif kind == "vits":
        c.vits = so.OfflineTtsVitsModelConfig(model=one(d, "*.onnx"), tokens=one(d, "tokens.txt"), data_dir=str(d / "espeak-ng-data"))
    elif kind == "kitten":
        c.kitten = so.OfflineTtsKittenModelConfig(model=one(d, "model*.onnx"), voices=one(d, "voices.bin"), tokens=one(d, "tokens.txt"), data_dir=str(d / "espeak-ng-data"))
    elif kind == "kokoro":
        lex = ",".join(str(d / n) for n in ("lexicon-us-en.txt", "lexicon-zh.txt") if (d / n).is_file())
        c.kokoro = so.OfflineTtsKokoroModelConfig(model=one(d, "model*.onnx"), voices=one(d, "voices.bin"), tokens=one(d, "tokens.txt"), lexicon=lex,
                                                  data_dir=str(d / "espeak-ng-data"), dict_dir=str(d / "dict"),
                                                  lang=ESPEAK.get(lang, "en-us"))
    elif kind == "pocket":
        c.pocket = so.OfflineTtsPocketModelConfig(lm_flow=one(d, "lm_flow*.onnx"), lm_main=one(d, "lm_main*.onnx"), encoder=one(d, "encoder*.onnx"),
                                                  decoder=one(d, "decoder*.onnx"), text_conditioner=one(d, "text_conditioner*.onnx"),
                                                  vocab_json=one(d, "vocab.json"), token_scores_json=one(d, "token_scores.json"))
    else:
        raise RuntimeError("type de voix inconnu")
    return so.OfflineTts(so.OfflineTtsConfig(model=c, max_num_sentences=1))


def read_wav(path):
    with wave.open(str(path), "rb") as w:
        if w.getsampwidth() != 2:
            raise RuntimeError("audio : 16 bits attendus")
        ch, rate = w.getnchannels(), w.getframerate()
        pcm = array.array("h")
        pcm.frombytes(w.readframes(min(w.getnframes(), rate * 180)))
    return [pcm[i] / 32768.0 for i in range(0, len(pcm), ch)], rate


def tts(r):
    d, kind = pathlib.Path(r["dir"]), r["type"]
    key = (kind, str(d), r.get("lang") if kind == "kokoro" else None)
    if CACHE.get("tts_key") != key:
        CACHE.pop("tts", None)
        CACHE["tts"], CACHE["tts_key"] = make_tts(kind, d, r.get("lang", "")), key
    model = CACHE["tts"]
    g = so.GenerationConfig()
    g.sid, g.speed = int(r.get("sid", 0)), float(r.get("speed", 1.0))
    if kind == "supertonic":
        g.num_steps = 8
        g.extra = {"lang": r.get("lang", "en")}
    elif kind == "pocket":
        ref = sorted((d / "test_wavs").glob("*.wav"))
        if not ref:
            raise RuntimeError("voix de référence absente du modèle")
        g.reference_audio, g.reference_sample_rate = read_wav(ref[g.sid % len(ref)])
        g.sid, g.num_steps = 0, 5
    audio = model.generate(r["text"], g)
    if not len(audio.samples):
        raise RuntimeError("aucun son produit")
    if not so.write_wave(r["out"], audio.samples, audio.sample_rate):
        raise RuntimeError("écriture du son impossible")
    return {"seconds": len(audio.samples) / audio.sample_rate}


def make_stt(kind, d, lang):
    t = dict(num_threads=THREADS, provider="cpu")
    if kind == "nemo_transducer":
        return so.OfflineRecognizer.from_transducer(encoder=one(d, "encoder*.onnx"), decoder=one(d, "decoder*.onnx"), joiner=one(d, "joiner*.onnx"),
                                                    tokens=one(d, "tokens.txt"), model_type="nemo_transducer", **t)
    if kind == "whisper":
        return so.OfflineRecognizer.from_whisper(encoder=one(d, "*encoder*.onnx"), decoder=one(d, "*decoder*.onnx"), tokens=one(d, "*tokens.txt"),
                                                 language=lang, task="transcribe", **t)
    if kind == "canary":
        return so.OfflineRecognizer.from_nemo_canary(encoder=one(d, "encoder*.onnx"), decoder=one(d, "decoder*.onnx"), tokens=one(d, "tokens.txt"),
                                                     src_lang=lang, tgt_lang=lang, **t)
    if kind == "sense_voice":
        return so.OfflineRecognizer.from_sense_voice(model=one(d, "model*.onnx"), tokens=one(d, "tokens.txt"),
                                                     language=lang if lang in ("zh", "en", "ja", "ko", "yue") else "", use_itn=True, **t)
    if kind == "qwen3":
        return so.OfflineRecognizer.from_qwen3_asr(conv_frontend=one(d, "conv_frontend*.onnx"), encoder=one(d, "encoder*.onnx"), decoder=one(d, "decoder*.onnx"),
                                                   tokenizer=str(d / "tokenizer"), **t)
    if kind == "moonshine":
        return so.OfflineRecognizer.from_moonshine_v2(encoder=one(d, "encoder*.ort", "encoder*.onnx"),
                                                      decoder=one(d, "decoder*.ort", "decoder*.onnx"), tokens=one(d, "tokens.txt"), **t)
    if kind == "online_transducer":
        return so.OnlineRecognizer.from_transducer(encoder=one(d, "encoder*.onnx"), decoder=one(d, "decoder*.onnx"), joiner=one(d, "joiner*.onnx"),
                                                   tokens=one(d, "tokens.txt"), **t)
    raise RuntimeError("type de modèle d'écoute inconnu")


def tidy(t):
    return t.capitalize() if t.isupper() else t      # SenseVoice rend parfois tout en majuscules


def stt(r):
    d, kind, lang = pathlib.Path(r["dir"]), r["type"], r.get("lang", "fr")
    key = (kind, str(d), lang if kind in ("whisper", "canary", "sense_voice") else None)
    if CACHE.get("stt_key") != key:
        CACHE.pop("stt", None)
        CACHE["stt"], CACHE["stt_key"] = make_stt(kind, d, lang), key
    rec = CACHE["stt"]
    samples, rate = read_wav(r["wav"])
    if kind == "online_transducer":
        s = rec.create_stream()
        s.accept_waveform(rate, samples)
        s.accept_waveform(rate, [0.0] * int(rate * 0.6))
        s.input_finished()
        while rec.is_ready(s):
            rec.decode_stream(s)
        return {"text": tidy(rec.get_result(s))}
    # Whisper et Canary ne lisent que 30 s à la fois : on découpe
    step = rate * 29 if kind in ("whisper", "canary") else len(samples) or 1
    parts = []
    for i in range(0, len(samples), step):
        s = rec.create_stream()
        s.accept_waveform(rate, samples[i:i + step])
        rec.decode_stream(s)
        parts.append(s.result.text.strip())
    return {"text": tidy(" ".join(x for x in parts if x))}


def main():
    for line in sys.stdin.buffer:
        try:
            r = json.loads(line)
        except ValueError:
            continue
        try:
            res = dict({"tts": tts, "stt": stt}[r["op"]](r), ok=True)
        except Exception as e:
            res = {"ok": False, "error": f"{type(e).__name__} : {str(e)[:300]}"}
        OUT.write(json.dumps(dict(res, id=r.get("id"))) + "\n")
        OUT.flush()


if __name__ == "__main__":
    main()
