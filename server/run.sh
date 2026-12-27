#!/bin/sh
cd "$(dirname "$0")" || exit 1
[ -f .env ] || cp .env.example .env
if [ ! -d venv ]; then
  python3 -m venv venv && venv/bin/pip install -r requirements.txt || exit 1
  if grep -qE '^(STT=whisperx|SEPARATE=demucs)' .env; then venv/bin/pip install -r requirements-local.txt; fi
fi
exec venv/bin/python main.py
