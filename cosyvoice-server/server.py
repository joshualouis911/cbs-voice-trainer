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
from fastapi.responses import Response  # noqa: E402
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
    return {k: {"spk_cached": v["spk"], "transcript": v["text"][:80]} for k, v in voices.items()}


# ------------------------------------------------------------------ synthesis
def _collect(gen) -> torch.Tensor:
    parts = [out["tts_speech"] for out in gen]
    return torch.cat(parts, dim=1) if parts else torch.zeros(1, 0)


def synthesize(text: str, voice_key: str | None, tone: str | None) -> np.ndarray:
    v = voices.get(voice_key or "") or voices.get("british_male") or next(iter(voices.values()), None)
    if v is None:
        raise HTTPException(503, "no voice prompts available")
    instruct = TONE_INSTRUCT.get((tone or "neutral").lower())
    with gen_lock, torch.inference_mode():
        if instruct:
            speech = _collect(model.inference_instruct2(
                text, f"{SYSTEM} {instruct}{END}", v["wav"], stream=False, speed=SPEED))
        elif v.get("spk"):
            speech = _collect(model.inference_zero_shot(
                text, "", "", zero_shot_spk_id=voice_key, stream=False, speed=SPEED))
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
    }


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
