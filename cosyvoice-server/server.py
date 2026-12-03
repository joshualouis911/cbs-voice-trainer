"""
CMS Voice Training - CosyVoice 3 TTS sidecar
Serves Fun-CosyVoice3-0.5B-2512 over HTTP for the GPU voice server.

  POST /tts  {"text", "voiceKey", "tone"} -> raw PCM int16 mono @ OUT_SAMPLE_RATE
  GET  /health
  POST /voices/refresh

Voices come from the same folder Chatterbox uses (voices/*.wav). For each one a
short prompt clip (<=12 s, 16 kHz mono, cut at a quiet point) and its transcript
are prepared once and cached under voices/.cosyvoice/. The transcript comes from
faster-whisper on CPU so this container doesn't need the main Whisper model.
"""
import json
import logging
import os
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, "/opt/CosyVoice")
sys.path.insert(0, "/opt/CosyVoice/third_party/Matcha-TTS")

import numpy as np  # noqa: E402
import torch  # noqa: E402
import torchaudio  # noqa: E402
from fastapi import FastAPI, HTTPException  # noqa: E402
from fastapi.responses import Response, StreamingResponse  # noqa: E402
from pydantic import BaseModel  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s [cosyvoice] %(message)s")
log = logging.getLogger("cosyvoice")

MODEL_ID = os.getenv("COSY_MODEL_ID", "FunAudioLLM/Fun-CosyVoice3-0.5B-2512")
MODEL_DIR = Path(os.getenv("COSY_MODEL_DIR", "/models/Fun-CosyVoice3-0.5B"))
VOICES_DIR = Path(os.getenv("VOICES_DIR", "/app/voices"))
CACHE_DIR = VOICES_DIR / ".cosyvoice"
OUT_SR = int(os.getenv("OUT_SAMPLE_RATE", "24000"))
PROMPT_MAX_S = float(os.getenv("PROMPT_MAX_S", "12"))
PROMPT_MIN_S = float(os.getenv("PROMPT_MIN_S", "6"))
SPEED = float(os.getenv("COSY_SPEED", "1.0"))
PROMPT_CACHE = os.getenv("COSY_PROMPT_CACHE", "1") == "1"   # reuse prompt features per voice+tone
# Streaming: speech tokens (25 per second of audio) to collect before the first audio chunk;
# later chunks double up to STREAM_MAX_HOP. Upstream grows token_hop_len on the model object
# and never resets it, so after one request every first chunk waited ~4 s - reset per request.
STREAM_FIRST_HOP = int(os.getenv("COSY_STREAM_FIRST_HOP", "20"))
STREAM_MAX_HOP = int(os.getenv("COSY_STREAM_MAX_HOP", "100"))
SYSTEM = "You are a helpful assistant."
END = "<|endofprompt|>"

# Tone -> natural-language instruction (CosyVoice 3 instruct mode).
# "neutral" uses plain zero-shot cloning. Editable at runtime via /config.
TONE_INSTRUCT = {
    "neutral": None,
    "calm": "Speak in a calm, gentle and patient tone.",
    "nervous": "Speak nervously and hesitantly, with an anxious tone.",
    "confused": "Speak in a confused, uncertain tone.",
    "frustrated": "Speak in a frustrated, impatient tone.",
    "angry": "Speak angrily, with a sharp and raised voice.",
    "upset": "Speak in a sad, upset tone, as if close to tears.",
    "demanding": "Speak firmly and forcefully, in a demanding tone.",
    "distressed": "Speak in a distressed, tearful and shaky voice.",
}

app = FastAPI(title="CMS Voice - CosyVoice 3 sidecar")
model = None
model_sr = 24000
gen_lock = threading.Lock()          # one generation at a time on the GPU
voices: dict[str, dict] = {}         # key -> {"wav": path, "text": transcript, "spk": bool}
_asr = None


class TTSRequest(BaseModel):
    text: str
    voiceKey: str | None = None
    tone: str | None = "neutral"


# ---------------------------------------------------------------- model load
def load_model() -> None:
    global model, model_sr
    if not (MODEL_DIR / "cosyvoice3.yaml").exists() and not any(MODEL_DIR.glob("*.yaml")):
        from huggingface_hub import snapshot_download
        log.info("Downloading %s -> %s", MODEL_ID, MODEL_DIR)
        snapshot_download(MODEL_ID, local_dir=str(MODEL_DIR))
    from cosyvoice.cli.cosyvoice import AutoModel
    t = time.time()
    model = AutoModel(model_dir=str(MODEL_DIR))
    model_sr = int(getattr(model, "sample_rate", 24000))
    log.info("CosyVoice 3 loaded in %.1fs (sample rate %d)", time.time() - t, model_sr)


# ------------------------------------------------------------- voice prompts
def _asr_model():
    global _asr
    if _asr is None:
        from faster_whisper import WhisperModel
        _asr = WhisperModel(os.getenv("PROMPT_ASR_MODEL", "small.en"), device="cpu", compute_type="int8")
    return _asr


def _cut_prompt(src: Path, dst: Path) -> None:
    """Mono 16 kHz, leading silence trimmed, cut at the quietest 50 ms frame
    between PROMPT_MIN_S and PROMPT_MAX_S so we don't cut mid-word."""
    wav, sr = torchaudio.load(str(src))
    wav = wav.mean(dim=0, keepdim=True)
    if sr != 16000:
        wav = torchaudio.functional.resample(wav, sr, 16000)
    x = wav[0].numpy()
    frame = 800  # 50 ms
    n = len(x) // frame
    rms = np.sqrt(np.mean(x[: n * frame].reshape(n, frame) ** 2, axis=1) + 1e-12)
    thr = max(rms.max() * 0.05, 1e-4)
    start = int(np.argmax(rms > thr)) * frame
    x = x[start:]
    if len(x) > PROMPT_MAX_S * 16000:
        lo, hi = int(PROMPT_MIN_S * 20), int(PROMPT_MAX_S * 20)
        n2 = len(x) // frame
        r2 = np.sqrt(np.mean(x[: n2 * frame].reshape(n2, frame) ** 2, axis=1) + 1e-12)
        cut = lo + int(np.argmin(r2[lo:hi]))
        x = x[: cut * frame]
    torchaudio.save(str(dst), torch.from_numpy(x).unsqueeze(0), 16000)


def prepare_voice(key: str, src: Path) -> dict:
    CACHE_DIR.mkdir(exist_ok=True)
    meta_p, clip_p = CACHE_DIR / f"{key}.json", CACHE_DIR / f"{key}.16k.wav"
    stamp = src.stat().st_mtime
    if meta_p.exists() and clip_p.exists():
        meta = json.loads(meta_p.read_text())
        if meta.get("src_mtime") == stamp:
            return {"wav": str(clip_p), "text": meta["text"]}
    _cut_prompt(src, clip_p)
    segs, _ = _asr_model().transcribe(str(clip_p), language="en", beam_size=1)
    text = " ".join(s.text.strip() for s in segs).strip()
    meta_p.write_text(json.dumps({"text": text, "src_mtime": stamp}))
    log.info("[voice] prepared %s (%d chars of transcript)", key, len(text))
    return {"wav": str(clip_p), "text": text}


def refresh_voices() -> dict:
    found = {}
    for f in sorted(VOICES_DIR.glob("*.wav")):
        try:
            v = prepare_voice(f.stem, f)
            spk = False
            add = getattr(model, "add_zero_shot_spk", None)
            if callable(add) and v["text"]:
                try:
                    add(f"{SYSTEM}{END}{v['text']}", v["wav"], f.stem)
                    spk = True
                except Exception as e:  # cache is an optimisation only
                    log.warning("[voice] add_zero_shot_spk(%s) failed: %s", f.stem, e)
            found[f.stem] = {**v, "spk": spk}
        except Exception as e:
            log.warning("[voice] skip %s: %s", f.name, e)
    voices.clear()
    voices.update(found)
    _prompt_cache.clear()
    return {k: {"spk_cached": v["spk"], "transcript": v["text"][:80]} for k, v in voices.items()}


# ------------------------------------------------------------------ synthesis
def _collect(gen) -> torch.Tensor:
    parts = [out["tts_speech"] for out in gen]
    return torch.cat(parts, dim=1) if parts else torch.zeros(1, 0)


_prompt_cache: dict[tuple, dict] = {}   # (voice, instruct) -> frontend prompt features


def _prompt_inputs(v: dict, voice_key: str, instruct: str | None) -> dict:
    """Prompt features (speech tokens, mel, speaker embedding, prompt text tokens) for a
    voice + tone, computed once. inference_instruct2 recomputes these from the wav on
    every call, which cost ~1.3 s per sentence. Call with gen_lock held."""
    key = (voice_key, instruct or "")
    cached = _prompt_cache.get(key)
    if cached is None:
        fe = model.frontend
        if instruct:
            inp = fe.frontend_instruct2("x", f"{SYSTEM} {instruct}{END}", v["wav"], model_sr, "")
        else:
            inp = fe.frontend_zero_shot("x", f"{SYSTEM}{END}{v['text']}", v["wav"], model_sr, "")
        inp.pop("text", None)
        inp.pop("text_len", None)
        cached = _prompt_cache[key] = inp
    return cached


def _run_cached(text: str, base: dict):
    """Same loop as CosyVoice's inference_* methods, reusing cached prompt features."""
    fe = model.frontend
    for seg in fe.text_normalize(text, split=True, text_frontend=True):
        tok, tok_len = fe._extract_text_token(seg)
        yield from model.model.tts(**base, text=tok, text_len=tok_len, stream=False, speed=SPEED)


def _resolve_voice(voice_key: str | None):
    for k in (voice_key or "", "british_male"):
        if k in voices:
            return k, voices[k]
    if voices:
        k = next(iter(voices))
        return k, voices[k]
    raise HTTPException(503, "no voice prompts available")


def synthesize(text: str, voice_key: str | None, tone: str | None) -> np.ndarray:
    key, v = _resolve_voice(voice_key)
    instruct = TONE_INSTRUCT.get((tone or "neutral").lower())
    with gen_lock, torch.inference_mode():
        if PROMPT_CACHE:
            speech = _collect(_run_cached(text, _prompt_inputs(v, key, instruct)))
        elif instruct:
            speech = _collect(model.inference_instruct2(
                text, f"{SYSTEM} {instruct}{END}", v["wav"], stream=False, speed=SPEED))
        else:
            speech = _collect(model.inference_zero_shot(
                text, f"{SYSTEM}{END}{v['text']}", v["wav"], stream=False, speed=SPEED))
    if model_sr != OUT_SR:
        speech = torchaudio.functional.resample(speech, model_sr, OUT_SR)
    return speech.squeeze(0).float().clamp(-1, 1).cpu().numpy()


# ------------------------------------------------------------------ endpoints
@app.on_event("startup")
def _startup() -> None:
    load_model()
    log.info("voices: %s", list(refresh_voices()))
    try:  # warm up so the first real turn isn't cold
        synthesize("Hello, thanks for picking up.", next(iter(voices), None), "neutral")
    except Exception as e:
        log.warning("warm-up failed: %s", e)
    if PROMPT_CACHE:
        threading.Thread(target=_warm_prompt_cache, daemon=True).start()


def _warm_prompt_cache() -> None:
    """Fill the prompt cache for every voice x tone in the background, one at a time,
    so live requests only ever wait for one entry."""
    t, n = time.time(), 0
    for key, v in list(voices.items()):
        for instruct in dict.fromkeys(TONE_INSTRUCT.values()):
            try:
                with gen_lock, torch.inference_mode():
                    _prompt_inputs(v, key, instruct)
                n += 1
            except Exception as e:
                log.warning("[cache] %s/%s failed: %s", key, (instruct or "neutral")[:20], e)
    log.info("[cache] prompt features ready: %d voice/tone pairs in %.1fs", n, time.time() - t)


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok" if model is not None else "loading",
        "model": MODEL_ID,
        "sample_rate_out": OUT_SR,
        "device": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu",
        "vram_allocated_gb": round(torch.cuda.memory_allocated() / 1e9, 2) if torch.cuda.is_available() else 0,
        "voices": sorted(voices),
        "tones": sorted(TONE_INSTRUCT),
        "prompt_cache": len(_prompt_cache) if PROMPT_CACHE else "off",
    }


@app.post("/tts/stream")
def tts_stream(req: TTSRequest):
    """Same as /tts but streams int16 PCM chunks as CosyVoice produces them, so playback
    can start long before the whole sentence is generated."""
    if model is None:
        raise HTTPException(503, "model loading")
    text = (req.text or "").strip()
    if not text:
        return Response(b"", media_type="application/octet-stream")
    key, v = _resolve_voice(req.voiceKey)
    instruct = TONE_INSTRUCT.get((req.tone or "neutral").lower())

    def gen():
        t, first, n, chunks = time.time(), None, 0, 0
        with gen_lock, torch.inference_mode():
            model.model.token_hop_len = STREAM_FIRST_HOP
            model.model.token_max_hop_len = STREAM_MAX_HOP
            base = _prompt_inputs(v, key, instruct)
            fe = model.frontend
            for seg in fe.text_normalize(text, split=True, text_frontend=True):
                tok, tok_len = fe._extract_text_token(seg)
                for out in model.model.tts(**base, text=tok, text_len=tok_len, stream=True, speed=SPEED):
                    x = out["tts_speech"]
                    if model_sr != OUT_SR:
                        x = torchaudio.functional.resample(x, model_sr, OUT_SR)
                    b = (x.squeeze(0).float().clamp(-1, 1).cpu().numpy() * 32767).astype(np.int16).tobytes()
                    if first is None:
                        first = time.time() - t
                    n += len(b)
                    chunks += 1
                    yield b
        log.info("[tts-stream] %d chars voice=%s tone=%s -> %.2fs audio in %d chunks, first chunk %.0f ms, total %.0f ms",
                 len(text), key, req.tone, n / 2 / OUT_SR, chunks, (first or 0) * 1000, (time.time() - t) * 1000)

    return StreamingResponse(gen(), media_type="application/octet-stream", headers={"X-Sample-Rate": str(OUT_SR)})


@app.post("/tts")
def tts(req: TTSRequest) -> Response:
    if model is None:
        raise HTTPException(503, "model loading")
    text = (req.text or "").strip()
    if not text:
        return Response(b"", media_type="application/octet-stream")
    t = time.time()
    audio = synthesize(text, req.voiceKey, req.tone)
    pcm = (audio * 32767).astype(np.int16).tobytes()
    ms = int((time.time() - t) * 1000)
    log.info("[tts] %d chars voice=%s tone=%s -> %.2fs audio in %d ms",
             len(text), req.voiceKey, req.tone, len(audio) / OUT_SR, ms)
    return Response(pcm, media_type="application/octet-stream",
                    headers={"X-Sample-Rate": str(OUT_SR), "X-Gen-Ms": str(ms)})


@app.post("/voices/refresh")
def voices_refresh() -> dict:
    with gen_lock:
        return refresh_voices()


@app.get("/config")
def get_config() -> dict:
    return {"toneInstruct": TONE_INSTRUCT, "speed": SPEED}


@app.post("/config")
def set_config(updates: dict) -> dict:
    TONE_INSTRUCT.update({k: (v or None) for k, v in (updates.get("toneInstruct") or {}).items()})
    return get_config()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8010")))
