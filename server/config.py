"""Настройки из .env и проверка, что установлено на этом ПК."""
import importlib.util
import os
import secrets
import shutil
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).parent
load_dotenv(ROOT / ".env")


def env(name, default=""):
    return (os.getenv(name) or default).strip()


def flag(name, default="0"):
    return env(name, default).lower() in ("1", "true", "yes", "on")


STT = env("STT", "whisperx")
WHISPER_MODEL = env("WHISPER_MODEL", "large-v3")
LANGUAGE = env("LANGUAGE") or None
HF_TOKEN = env("HF_TOKEN")
STT_BASE_URL, STT_API_KEY, STT_MODEL = env("STT_BASE_URL").rstrip("/"), env("STT_API_KEY"), env("STT_MODEL")
SEPARATE = env("SEPARATE", "demucs")
LLM_BASE_URL, LLM_API_KEY, LLM_MODEL = env("LLM_BASE_URL").rstrip("/"), env("LLM_API_KEY"), env("LLM_MODEL")
LLM_VISION, FRAME_BOXES = flag("LLM_VISION", "1"), flag("FRAME_BOXES")
PORT = int(env("PORT", "8765"))
JOBS = Path(env("JOBS_DIR") or ROOT / "jobs")


def has(mod):
    return importlib.util.find_spec(mod) is not None


def token():
    if env("TOKEN"):
        return env("TOKEN")
    f = ROOT / ".token"
    if not f.exists():
        f.write_text("".join(secrets.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(8)))
    return f.read_text().strip()


def llm_ready():
    return bool(LLM_BASE_URL and LLM_MODEL)


def problems():
    """Что мешает разбору. Пустой список — всё готово."""
    out = []
    if not shutil.which("ffmpeg"):
        out.append("Не найден ffmpeg: установите его и добавьте в PATH.")
    if STT == "whisperx" and not has("whisperx"):
        out.append("STT=whisperx, но WhisperX не установлен: pip install -r requirements-local.txt")
    if STT == "api" and not (STT_BASE_URL and STT_MODEL):
        out.append("STT=api: заполните STT_BASE_URL, STT_API_KEY и STT_MODEL в .env")
    if SEPARATE == "demucs" and not has("demucs"):
        out.append("SEPARATE=demucs, но Demucs не установлен: pip install -r requirements-local.txt или SEPARATE=none")
    return out


def summary():
    return "; ".join([
        "Текст: " + ("WhisperX" if STT == "whisperx" else "API"),
        "голоса: " + ("да" if STT == "whisperx" and HF_TOKEN else "нет"),
        "фон отдельно: " + ("да" if SEPARATE == "demucs" else "нет"),
        "имена: " + ((LLM_MODEL + (" + кадры" if LLM_VISION else "")) if llm_ready() else "нет, не задан LLM"),
    ])
