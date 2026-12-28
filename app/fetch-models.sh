#!/bin/sh
# Скачивает библиотеку sherpa-onnx и модели в папку APK. Нужно один раз перед сборкой;
# готовое приложение в сеть не ходит. Все файлы сверяются по контрольной сумме.
set -e
cd "$(dirname "$0")/android/app"
B=https://github.com/k2-fsa/sherpa-onnx/releases/download
A=src/main/assets/models
mkdir -p "$A" libs
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT

get() { # файл назначения, адрес, sha256
  [ -f "$1" ] && echo "$3  $1" | sha256sum -c - >/dev/null 2>&1 && return 0
  echo "Скачиваю $(basename "$1")"
  curl -fL --retry 4 -sS -o "$1" "$B/$2"
  echo "$3  $1" | sha256sum -c -
}
get libs/sherpa-onnx.aar v2.0.4/sherpa-onnx-2.0.4.aar 1a0408dd0b315e20c2f7a340476c56e5581e923f44e0dc38e9f7750640905efc
get "$A/silero_vad.onnx" asr-models/silero_vad.onnx 9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6
# Голоса: WeSpeaker CAM++. В имени есть «+», в адресе он кодируется.
get "$A/voice.onnx" "speaker-recongition-models/wespeaker_en_voxceleb_CAM%2B%2B.onnx" 00eddc01af58afef93d870df1138e41711619b4b7c1c505b48106ee003daa833

if [ ! -f "$A/gigaam.int8.onnx" ]; then      # русская речь: GigaAM v3
  get "$T/g.tbz" asr-models/sherpa-onnx-nemo-ctc-punct-giga-am-v3-russian-2025-12-16.tar.bz2 20e41e160efa6f2460a7ef6554cdbbb9e8fffb2b92e6bc708e9406bd8b9256ea
  tar xjf "$T/g.tbz" -C "$T"
  mv "$T"/sherpa-onnx-nemo-ctc-punct*/tokens.txt "$A/gigaam-tokens.txt"
  mv "$T"/sherpa-onnx-nemo-ctc-punct*/model.int8.onnx "$A/gigaam.int8.onnx"
fi
if [ ! -f "$A/whisper-encoder.int8.onnx" ]; then   # остальные языки: Whisper base
  get "$T/w.tbz" asr-models/sherpa-onnx-whisper-base.tar.bz2 911b2083efd7c0dca2ac3b358b75222660dc09fb716d64fbfc417ba6c99ff3de
  tar xjf "$T/w.tbz" -C "$T"
  mv "$T/sherpa-onnx-whisper-base/base-tokens.txt" "$A/whisper-tokens.txt"
  mv "$T/sherpa-onnx-whisper-base/base-decoder.int8.onnx" "$A/whisper-decoder.int8.onnx"
  mv "$T/sherpa-onnx-whisper-base/base-encoder.int8.onnx" "$A/whisper-encoder.int8.onnx"
fi
if [ ! -f "$A/vocals.fp16.onnx" ]; then      # речь отдельно от фона: Spleeter
  get "$T/s.tbz" source-separation-models/sherpa-onnx-spleeter-2stems-fp16.tar.bz2 d54561979bd2e08a51e7dbd99ac36bb47564e089eefd403636dbca93e811bba2
  tar xjf "$T/s.tbz" -C "$T"
  mv "$T"/sherpa-onnx-spleeter-2stems-fp16/accompaniment.fp16.onnx "$A/"
  mv "$T"/sherpa-onnx-spleeter-2stems-fp16/vocals.fp16.onnx "$A/"
fi
du -sh "$A"
