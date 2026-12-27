"""DubLab: сервер разбора видео. Запуск: python main.py"""
import json
import queue
import re
import secrets
import shutil
import socket
import threading
import traceback
import uuid
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

import config as C
import media
import names
import stt

TOKEN = C.token()
app = FastAPI(title="DubLab", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
todo: "queue.Queue[str]" = queue.Queue()
lock = threading.Lock()


def auth(x_token: str = Header("")):
    if not secrets.compare_digest(x_token.encode(), TOKEN.encode()):
        raise HTTPException(401, "Неверный код доступа")


def job_dir(jid: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}", jid) or not (C.JOBS / jid).is_dir():
        raise HTTPException(404, "Такой задачи нет")
    return C.JOBS / jid


def state(d: Path, **new):
    with lock:
        f = d / "state.json"
        s = json.loads(f.read_text("utf-8")) if f.exists() else {}
        if new:
            s.update(new)
            tmp = d / "state.tmp"
            tmp.write_text(json.dumps(s, ensure_ascii=False), "utf-8")
            tmp.replace(f)
        return s


def process(d: Path):
    def say(stage, progress):
        print(f"  {round(progress * 100):3d}%  {stage}")
        state(d, status="running", stage=stage, progress=progress)

    video, wav = d / "video.mp4", d / "audio.wav"
    say("Достаю звук", 0.02)
    media.extract(video, wav)
    speech, stems, notes = wav, False, []
    if C.SEPARATE == "demucs":
        say("Отделяю речь от фона", 0.05)
        speech, bg = media.separate(wav, d)
        for src, k in ((speech, "vocals"), (bg, "bg")):
            if not (d / f"{k}.m4a").exists():
                media.to_m4a(src, d / f"{k}.m4a")
        stems = True
    lines, n = stt.transcribe(speech, say)
    notes += n
    if not lines:
        raise RuntimeError("В видео не слышно речи.")
    lines.sort(key=lambda l: l["t0"])
    notes += names.name_lines(lines, state(d).get("title", ""), video, say)
    out = [dict(t0=round(l["t0"], 3), t1=round(l["t1"], 3), text=l["text"], name=l["name"], how=l["how"], box=l.get("box")) for l in lines]
    (d / "result.json").write_text(json.dumps(dict(lines=out, stems=stems, notes=notes), ensure_ascii=False, indent=1), "utf-8")
    for f in ("audio.wav", "vocals.wav", "bg.wav"):
        (d / f).unlink(missing_ok=True)
    shutil.rmtree(d / "demucs", ignore_errors=True)
    state(d, status="done", stage="Готово", progress=1)
    print(f"  Готово: реплик {len(out)}, имена: {', '.join(dict.fromkeys(l['name'] for l in out))}")


def worker():
    while True:
        d = C.JOBS / todo.get()
        try:
            process(d)
        except Exception as e:
            traceback.print_exc()
            state(d, status="error", error=str(e)[:600] or type(e).__name__)


class NewJob(BaseModel):
    title: str = ""


@app.get("/api/ping", dependencies=[Depends(auth)])
def ping():
    return dict(name="DubLab", summary=C.summary(), problems=C.problems())


@app.post("/api/jobs", dependencies=[Depends(auth)])
def create(j: NewJob):
    if p := C.problems():
        raise HTTPException(409, "Сервер не настроен. " + " ".join(p))
    jid = uuid.uuid4().hex
    (C.JOBS / jid).mkdir(parents=True)
    state(C.JOBS / jid, status="new", stage="Жду видео", progress=0, title=j.title[:200])
    return dict(id=jid)


@app.put("/api/jobs/{jid}/media", dependencies=[Depends(auth)])
async def put_media(jid: str, req: Request):
    d = job_dir(jid)
    tmp = d / "video.part"
    with tmp.open("wb") as f:
        async for chunk in req.stream():
            f.write(chunk)
    if not tmp.stat().st_size:
        raise HTTPException(400, "Видео не дошло")
    tmp.replace(d / "video.mp4")
    return dict(ok=True)


@app.post("/api/jobs/{jid}/start", dependencies=[Depends(auth)])
def start(jid: str):
    d = job_dir(jid)
    if not (d / "video.mp4").exists():
        raise HTTPException(409, "Сначала передайте видео")
    if state(d)["status"] not in ("queued", "running", "done"):
        state(d, status="queued", stage="В очереди", progress=0, error=None)
        todo.put(jid)
    return dict(ok=True)


@app.get("/api/jobs/{jid}", dependencies=[Depends(auth)])
def status(jid: str):
    return state(job_dir(jid))


@app.get("/api/jobs/{jid}/result", dependencies=[Depends(auth)])
def result(jid: str):
    f = job_dir(jid) / "result.json"
    if not f.exists():
        raise HTTPException(409, "Ещё не готово")
    return json.loads(f.read_text("utf-8"))


@app.get("/api/jobs/{jid}/stems/{name}.m4a", dependencies=[Depends(auth)])
def stem(jid: str, name: str):
    f = job_dir(jid) / f"{name}.m4a"
    if name not in ("bg", "vocals") or not f.exists():
        raise HTTPException(404, "Дорожки нет")
    return FileResponse(f, media_type="audio/mp4")


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # пакеты не отправляются, только выбор интерфейса
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def boot():
    C.JOBS.mkdir(parents=True, exist_ok=True)
    for d in C.JOBS.iterdir():  # после перезапуска доделываем то, что прервалось
        if d.is_dir() and state(d).get("status") in ("queued", "running"):
            state(d, status="queued", stage="В очереди", progress=0)
            todo.put(d.name)
    threading.Thread(target=worker, daemon=True).start()


if __name__ == "__main__":
    boot()
    print("\n  DubLab: сервер запущен. Впишите в приложении:")
    print(f"    Адрес ПК:     {lan_ip()}:{C.PORT}\n    Код доступа:  {TOKEN}\n")
    print("  " + C.summary())
    for p in C.problems():
        print("  ! " + p)
    print("  Остановить: Ctrl+C\n")
    uvicorn.run(app, host="0.0.0.0", port=C.PORT, log_level="warning")
