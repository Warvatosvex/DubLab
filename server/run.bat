@echo off
chcp 65001 >nul
set PYTHONUTF8=1
cd /d "%~dp0"
if not exist .env copy .env.example .env >nul
if not exist venv (
  python -m venv venv || (echo Install Python 3.10-3.12 from python.org & pause & exit /b 1)
  venv\Scripts\python -m pip install -r requirements.txt
  findstr /r /c:"^STT=whisperx" /c:"^SEPARATE=demucs" .env >nul && venv\Scripts\python -m pip install -r requirements-local.txt
)
venv\Scripts\python main.py
pause
