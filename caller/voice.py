"""
Turns the text of a call into an mp3.

ElevenLabs is used when ELEVENLABS_API_KEY is set. Every different text is generated (and paid for)
once and then reused from the cache. Without a key, or when ElevenLabs refuses (no credits left,
network), the free Microsoft voice is used, so a call is never lost because of the voice.

Optional settings: ELEVENLABS_VOICE_ID (one voice for everything), ELEVENLABS_VOICE_FEMALE,
ELEVENLABS_VOICE_MALE, ELEVENLABS_MODEL. eleven_multilingual_v2 has no Uzbek.
"""
import asyncio
import hashlib
import json
import logging
import os
import re
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

log = logging.getLogger("caller.voice")

EDGE_VOICES = {"female": "uz-UZ-MadinaNeural", "male": "uz-UZ-SardorNeural"}
ELEVEN_VOICES = {"female": "EXAVITQu4vr4xnSDxMaL", "male": "JBFqnCBsd6RMkjVDRZzb"}  # Sarah, George
ELEVEN_URL = "https://api.elevenlabs.io/v1/text-to-speech/{}?output_format=mp3_44100_128"
CACHE = Path(__file__).resolve().parent / "tts-cache"
CACHE_LIMIT = 2000  # files; the ones unused the longest go first

ONES = ["", "bir", "ikki", "uch", "to'rt", "besh", "olti", "yetti", "sakkiz", "to'qqiz"]
TENS = ["", "o'n", "yigirma", "o'ttiz", "qirq", "ellik", "oltmish", "yetmish", "sakson", "to'qson"]


def words(n: int) -> str:
    """450000 → "to'rt yuz ellik ming"."""
    if n == 0:
        return "nol"
    out = []
    for size, name in ((10**9, "milliard"), (10**6, "million"), (1000, "ming")):
        if n >= size:
            out += [words(n // size), name]
            n %= size
    if n >= 100:
        out += [ONES[n // 100], "yuz"]
        n %= 100
    out += [TENS[n // 10], ONES[n % 10]]
    return " ".join(filter(None, out))


def _phone(match: re.Match) -> str:
    return ", ".join(words(int(g)) if not g.startswith("0") else "nol " + words(int(g)) for g in match.groups() if g)


def spell(text: str) -> str:
    """Digits read badly in Uzbek, so they are written out before the text is sent to be voiced."""
    # +998 90 123 45 67, however it is spaced
    text = re.sub(r"(?<!\d)(?:\+?(998)[ \-]*)?\(?(\d{2})\)?[ \-]*(\d{3})[ \-]*(\d{2})[ \-]*(\d{2})(?!\d)", _phone, text)
    text = re.sub(r"(?<=\d)[ \u00a0](?=\d{3}(?!\d))", "", text)  # 1 200 000
    # "5-dekabr" is "beshinchi dekabr"
    text = re.sub(
        r"\b(\d{1,4})-(?=[A-Za-z])",
        lambda m: (lambda w: w + ("nchi " if w[-1] in "aio" else "inchi "))(words(int(m[1]))),
        text,
    )
    return re.sub(r"\d+", lambda m: words(int(m[0])) if len(m[0]) <= 12 else " ".join(words(int(d)) for d in m[0]), text)


def _request(url: str, key: str, body: dict) -> bytes:
    request = urllib.request.Request(
        url, data=json.dumps(body).encode(), headers={"xi-api-key": key, "content-type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=45) as response:
        return response.read()


def _prune():
    files = sorted(CACHE.glob("*.mp3"), key=lambda p: p.stat().st_mtime)
    for old in files[: max(0, len(files) - CACHE_LIMIT)]:
        old.unlink(missing_ok=True)


async def eleven(text: str, voice: str, env) -> bytes:
    key = env("ELEVENLABS_API_KEY")
    gender = voice if voice in ELEVEN_VOICES else "female"
    voice_id = env("ELEVENLABS_VOICE_ID") or env(f"ELEVENLABS_VOICE_{gender.upper()}") or ELEVEN_VOICES[gender]
    model = env("ELEVENLABS_MODEL", "eleven_v3")
    cached = CACHE / (hashlib.sha256(f"{model}|{voice_id}|{text}".encode()).hexdigest() + ".mp3")
    if cached.exists():
        cached.touch()
        return cached.read_bytes()
    audio = await asyncio.to_thread(
        _request, ELEVEN_URL.format(voice_id), key, {"text": text, "model_id": model, "language_code": "uz"}
    )
    CACHE.mkdir(exist_ok=True)
    part = cached.with_suffix(f".{os.getpid()}.part")
    part.write_bytes(audio)
    part.replace(cached)  # never leaves a half-written file behind
    _prune()
    return audio


async def edge(text: str, voice: str, path: str):
    import edge_tts

    await edge_tts.Communicate(text, EDGE_VOICES.get(voice, EDGE_VOICES["female"]), rate="-5%").save(path)


async def speak(text: str, voice: str, env) -> str:
    """Returns the path of a temporary mp3 which the caller removes after the call."""
    handle, path = tempfile.mkstemp(suffix=".mp3", prefix="call_")
    os.close(handle)
    # Said twice: the first seconds are often lost while the person lifts the phone.
    message = f"Assalomu alaykum. {text}"
    if env("ELEVENLABS_API_KEY"):
        try:
            # Generated once and played twice, so the repeat costs nothing.
            audio = await eleven(spell(message) + " ...", voice, env)
            Path(path).write_bytes(audio + audio)
            return path
        except urllib.error.HTTPError as e:
            log.warning("ElevenLabs %s: %s — using the free voice", e.code, e.read()[:300])
        except Exception as e:  # the call matters more than which voice reads it
            log.warning("ElevenLabs failed (%s) — using the free voice", type(e).__name__)
    await edge(f"{message} . . . Takrorlayman. {text} . . . Xayr, salomat bo'ling.", voice, path)
    return path
