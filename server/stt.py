"""Речь → реплики [{t0, t1, text, spk}]. spk — внутренний ключ голоса или None."""
from pathlib import Path

import numpy as np

import config as C
from media import ff


def lines_from_words(segments, max_gap=0.9, max_len=9.0):
    """Сегменты WhisperX → реплики: режем там, где сменился голос, есть пауза или фраза слишком длинная."""
    out = []
    for seg in segments:
        words = seg.get("words") or []
        if not any("start" in w for w in words):
            if seg.get("text", "").strip():
                out.append(dict(t0=seg["start"], t1=seg["end"], text=seg["text"].strip(), spk=seg.get("speaker")))
            continue
        cur, last_t = None, seg["start"]
        for w in words:
            a = w.get("start", last_t)
            b = w.get("end", max(a, last_t))
            spk = w.get("speaker") or (cur["spk"] if cur else seg.get("speaker"))
            long = cur and a - cur["t0"] > max_len and cur["text"][-1:] in ".!?…,;"
            if cur is None or spk != cur["spk"] or a - cur["t1"] > max_gap or long:
                if cur:
                    out.append(cur)
                cur = dict(t0=a, t1=b, text=w["word"].strip(), spk=spk)
            else:
                cur["text"] += " " + w["word"].strip()
                cur["t1"] = max(cur["t1"], b)
            last_t = b
        if cur:
            out.append(cur)
    # Одиночное слово с «чужим» голосом внутри фразы — почти всегда ошибка разметки.
    fixed = []
    for i, l in enumerate(out):
        prev, nxt = fixed[-1] if fixed else None, out[i + 1] if i + 1 < len(out) else None
        if (prev and nxt and l["t1"] - l["t0"] < 0.35 and prev["spk"] == nxt["spk"] != l["spk"]
                and l["t0"] - prev["t1"] < 0.25 and nxt["t0"] - l["t1"] < 0.25):
            l = {**l, "spk": prev["spk"]}
        if prev and prev["spk"] == l["spk"] and l["t0"] - prev["t1"] < 0.25 and l["t1"] - prev["t0"] < max_len and prev["text"][-1:] not in ".!?…":
            prev["text"] += " " + l["text"]
            prev["t1"] = l["t1"]
        else:
            fixed.append(l)
    return [l for l in fixed if l["t1"] > l["t0"] and l["text"]]


def whisperx_run(wav: Path, say):
    import gc

    import torch
    import whisperx

    dev = "cuda" if torch.cuda.is_available() else "cpu"

    def free():
        gc.collect()
        if dev == "cuda":
            torch.cuda.empty_cache()

    audio = whisperx.load_audio(str(wav))
    say("Распознаю речь", 0.35)
    model = whisperx.load_model(C.WHISPER_MODEL, dev, compute_type="float16" if dev == "cuda" else "int8", language=C.LANGUAGE)
    res = model.transcribe(audio, batch_size=8 if dev == "cuda" else 4)
    lang = res["language"]
    del model
    free()
    say("Уточняю таймкоды", 0.6)
    notes = []
    try:
        am, meta = whisperx.load_align_model(language_code=lang, device=dev)
        res = whisperx.align(res["segments"], am, meta, audio, dev, return_char_alignments=False)
        del am
        free()
    except ValueError:
        notes.append(f"Для языка {lang} нет точного выравнивания, границы реплик приблизительные.")
    if C.HF_TOKEN:
        say("Различаю голоса", 0.7)
        from whisperx.diarize import DiarizationPipeline
        dia = DiarizationPipeline(token=C.HF_TOKEN, device=dev)(audio)
        res = whisperx.assign_word_speakers(dia, res)
        free()
    return lines_from_words(res["segments"]), notes


def quiet_cuts(pcm, rate, step=600, search=15):
    """Точки разреза около каждых 10 минут, в самом тихом месте рядом."""
    w = rate // 10
    n = len(pcm) // w
    env = np.abs(pcm[: n * w].astype(np.float32)).reshape(n, w).mean(1) if n else np.zeros(0)
    cuts, t = [0.0], step
    total = len(pcm) / rate
    while t < total - 60:
        a = int((t - search) * 10)
        k = a + int(env[a: int((t + search) * 10)].argmin())
        cuts.append((k + 0.5) / 10)
        t = cuts[-1] + step
    return cuts + [total]


def api_run(wav: Path, say):
    import httpx

    raw = wav.with_suffix(".s16")
    ff("-i", wav, "-ac", "1", "-ar", "16000", "-f", "s16le", raw)
    cuts = quiet_cuts(np.fromfile(raw, np.int16), 16000)
    raw.unlink()
    out = []
    for i, (a, b) in enumerate(zip(cuts, cuts[1:])):
        say("Распознаю речь", 0.35 + 0.3 * i / (len(cuts) - 1))
        part = wav.with_name(f"part{i}.mp3")
        ff("-ss", f"{a:.2f}", "-t", f"{b - a:.2f}", "-i", wav, "-ac", "1", "-ar", "16000", "-b:a", "64k", part)
        data = {"model": C.STT_MODEL, "response_format": "verbose_json"}
        if C.LANGUAGE:
            data["language"] = C.LANGUAGE
        with part.open("rb") as f:
            r = httpx.post(f"{C.STT_BASE_URL}/audio/transcriptions", timeout=600, data=data,
                           headers={"Authorization": f"Bearer {C.STT_API_KEY}"}, files={"file": (part.name, f, "audio/mpeg")})
        part.unlink()
        if r.status_code >= 400:
            raise RuntimeError(f"Сервис распознавания ответил {r.status_code}: {r.text[:300]}")
        segs = r.json().get("segments")
        if segs is None:
            raise RuntimeError("Сервис распознавания не вернул таймкоды. Нужна модель с verbose_json, например whisper-large-v3 или whisper-1.")
        for s in segs:
            if s["text"].strip() and s.get("no_speech_prob", 0) < 0.85:
                out.append(dict(t0=a + s["start"], t1=min(b, a + s["end"]), text=s["text"].strip(), spk=None))
    return [l for l in out if l["t1"] > l["t0"]], []


def transcribe(wav: Path, say):
    return whisperx_run(wav, say) if C.STT == "whisperx" else api_run(wav, say)
