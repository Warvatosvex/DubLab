"""Обёртки над ffmpeg и Demucs."""
import base64
import subprocess
import sys
from pathlib import Path


def run(args, what):
    r = subprocess.run([str(a) for a in args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise RuntimeError(f"{what}: {(r.stderr or r.stdout).strip()[-500:]}")
    return r.stdout


def ff(*args, what="ffmpeg"):
    return run(["ffmpeg", "-y", "-v", "error", *args], what)


def extract(video: Path, wav: Path):
    if not wav.exists():
        tmp = wav.with_suffix(".tmp.wav")
        ff("-i", video, "-map", "0:a:0", "-ac", "2", "-ar", "44100", tmp, what="Не удалось достать звук из видео")
        tmp.replace(wav)


def separate(wav: Path, out: Path):
    """Demucs: две дорожки — vocals и всё остальное. Возвращает пути wav."""
    voc, rest = out / "vocals.wav", out / "bg.wav"
    if not (voc.exists() and rest.exists()):
        run([sys.executable, "-m", "demucs", "--two-stems", "vocals", "-n", "htdemucs", "-o", out / "demucs", wav], "Demucs")
        d = out / "demucs" / "htdemucs" / wav.stem
        (d / "vocals.wav").replace(voc)
        (d / "no_vocals.wav").replace(rest)
    return voc, rest


def to_m4a(src: Path, dst: Path):
    tmp = dst.with_name("tmp-" + dst.name)
    ff("-i", src, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", tmp)
    tmp.replace(dst)


def frame(video: Path, t: float, width=512) -> str | None:
    """Кадр в base64 JPEG или None"""
    r = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{max(0, t):.2f}", "-i", str(video), "-frames:v", "1",
                        "-vf", f"scale={width}:-2", "-f", "mjpeg", "-q:v", "5", "-"], capture_output=True)
    return base64.b64encode(r.stdout).decode() if r.returncode == 0 and r.stdout else None
