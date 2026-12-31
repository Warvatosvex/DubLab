#!/bin/sh
# Запуск проверки на подключённом эмуляторе или телефоне. Итоги печатаются строками DubLabTest.
cd "$(dirname "$0")/android/app/build/outputs/apk"
adb install -r -g debug/app-debug.apk || exit 1
adb install -r -g androidTest/debug/app-debug-androidTest.apk || exit 1
adb logcat -c
adb shell am instrument -w app.dublab.studio.test/androidx.test.runner.AndroidJUnitRunner > /tmp/out.txt 2>&1
adb logcat -d > /tmp/log.txt
grep -E "DubLabTest" /tmp/log.txt | sed 's/.*DubLabTest *: /::notice::/'
grep -E "Loading app at|enderer process|has died|ActivityTaskManager.*(elaunch|onfig)|WIN DEATH" /tmp/log.txt | cut -c1-260 | tail -14 | sed 's/^/::notice::/'
if grep -q "^OK (" /tmp/out.txt; then exit 0; fi
grep -vE "^\s*at (org.junit|androidx|java|android)" /tmp/out.txt | head -8 | cut -c1-900 | sed 's/^/::error::/'
grep -E "AndroidRuntime|DubLab |UnsatisfiedLink|sherpa|FATAL|Capacitor/Console" /tmp/log.txt | grep -E " [EF] " | tail -8 | cut -c1-500 | sed 's/^/::error::/'
exit 1
