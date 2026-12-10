"""Services vocaux extérieurs, facultatifs : ElevenLabs (clé de Monsieur) et tout serveur compatible OpenAI
(/audio/transcriptions et /audio/speech). Les clés viennent du coffre ; elles ne partent qu'à leur service."""
import json, uuid, urllib.request, urllib.error
from core import vault
from remote.server.voice import hub

ELEVEN = "https://api.elevenlabs.io/v1"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):        # une clé ne suit jamais une redirection
        return None


_OPEN = urllib.request.build_opener(_NoRedirect)


def _call(url, headers, data=None, timeout=90):
    rq = urllib.request.Request(url, data=data, headers={"User-Agent": "ClaudyBot-Remote", **headers})
    try:
        with _OPEN.open(rq, timeout=timeout) as r:
            return r.read(), r.headers.get("Content-Type", "")
    except urllib.error.HTTPError as e:
        detail = e.read(400).decode("utf-8", "replace")
        msg = {401: "clé refusée", 403: "accès refusé", 404: "adresse introuvable", 429: "quota dépassé"}.get(e.code, f"erreur {e.code}")
        raise RuntimeError(f"service vocal : {msg}" + (f" ({detail[:120]})" if e.code in (400, 422) else "")) from None
    except urllib.error.URLError as e:
        raise RuntimeError(f"service vocal injoignable ({type(e.reason).__name__})") from None


def _multipart(fields, wav):
    b = uuid.uuid4().hex
    out = bytearray()
    for k, v in fields.items():
        out += f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    out += f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="voix.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode()
    out += wav + f"\r\n--{b}--\r\n".encode()
    return bytes(out), f"multipart/form-data; boundary={b}"


def _eleven_key():
    k = vault.get(hub.SECRETS["eleven"])
    if not k:
        raise RuntimeError("ajoutez d'abord votre clé ElevenLabs")
    return k


def _server():
    st = hub.settings()
    if not st["server_url"]:
        raise RuntimeError("indiquez d'abord l'adresse de votre serveur vocal")
    k = vault.get(hub.SECRETS["server"])
    return st, st["server_url"].rstrip("/"), {"Authorization": "Bearer " + k} if k else {}


def eleven_voices():
    data, _ = _call(ELEVEN + "/voices", {"xi-api-key": _eleven_key()})
    return [{"id": v["voice_id"], "name": v.get("name", "?"), "gender": (v.get("labels") or {}).get("gender", "")[:1]}
            for v in json.loads(data).get("voices", [])][:100]


def stt(which, wav, lang):
    code = (lang or "fr").split("-")[0]
    if which == "eleven":
        key, err = _eleven_key(), None
        for model in ("scribe_v2", "scribe_v1"):
            body, ctype = _multipart({"model_id": model, "language_code": code, "tag_audio_events": "false"}, wav)
            try:
                data, _ = _call(ELEVEN + "/speech-to-text", {"xi-api-key": key, "Content-Type": ctype}, body)
                return json.loads(data).get("text", "")
            except RuntimeError as e:
                err = e
                if not any(c in str(e) for c in ("erreur 400", "erreur 422")):
                    break
        raise err
    st, base, auth = _server()
    body, ctype = _multipart({"model": st["server_stt_model"], "language": code, "response_format": "json"}, wav)
    data, _ = _call(base + "/audio/transcriptions", {**auth, "Content-Type": ctype}, body)
    return json.loads(data).get("text", "")


def tts(which, text, voice, speed):
    if which == "eleven":
        st = hub.settings()
        vid = str(voice or st["eleven_voice"] or "")
        if not vid.isalnum():
            vs = eleven_voices()
            if not vs:
                raise RuntimeError("aucune voix sur ce compte ElevenLabs")
            vid = vs[0]["id"]
        body = json.dumps({"text": text, "model_id": st["eleven_model"], "voice_settings": {"speed": max(0.7, min(1.2, speed))}}).encode()
        data, _ = _call(f"{ELEVEN}/text-to-speech/{vid}?output_format=mp3_44100_128", {"xi-api-key": _eleven_key(), "Content-Type": "application/json"}, body)
        return data, "audio/mpeg"
    st, base, auth = _server()
    body = json.dumps({"model": st["server_tts_model"], "input": text, "voice": str(voice or st["server_voice"]) if str(voice or "0") != "0" else st["server_voice"],
                       "response_format": "wav", "speed": speed}).encode()
    data, ctype = _call(base + "/audio/speech", {**auth, "Content-Type": "application/json"}, body)
    return data, ctype if ctype.startswith("audio/") else "audio/wav"
