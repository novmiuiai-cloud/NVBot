#!/usr/bin/env sh
set -u

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$SCRIPT_DIR"

mkdir -p ./logs ./temp ./session
LOG_FILE="./logs/nvbot.log"
MAX_RAM_MB="${NODE_MAX_RAM_MB:-384}"
LOG_MAX_BYTES="${LOG_MAX_BYTES:-2097152}"

HAVE_WAKE_LOCK=0
if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock >/dev/null 2>&1 || true
  HAVE_WAKE_LOCK=1
fi

STOP_REQUESTED=0
CHILD_PID=""

cleanup_exit() {
  STOP_REQUESTED=1
  if [ -n "$CHILD_PID" ] && kill -0 "$CHILD_PID" 2>/dev/null; then
    kill -TERM "$CHILD_PID" 2>/dev/null || true
    wait "$CHILD_PID" 2>/dev/null || true
  fi
  if [ "$HAVE_WAKE_LOCK" -eq 1 ] && command -v termux-wake-unlock >/dev/null 2>&1; then
    termux-wake-unlock >/dev/null 2>&1 || true
  fi
  exit 0
}

trap cleanup_exit INT TERM

rotate_log() {
  if [ -f "$LOG_FILE" ]; then
    SIZE="$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)"
    if [ "$SIZE" -gt "$LOG_MAX_BYTES" ]; then
      tail -c 262144 "$LOG_FILE" > "${LOG_FILE}.tmp" 2>/dev/null && mv "${LOG_FILE}.tmp" "$LOG_FILE"
    fi
  fi
}

echo "[NVBot] Supervisor ringan aktif (batas heap Node: ${MAX_RAM_MB} MB)."
BACKOFF=5

while [ "$STOP_REQUESTED" -eq 0 ]; do
  rotate_log
  rm -rf ./temp/* 2>/dev/null || true

  START_TS="$(date +%s)"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Menjalankan NVBot..." | tee -a "$LOG_FILE"

  node --max-old-space-size="$MAX_RAM_MB" index.js 2>&1 | tee -a "$LOG_FILE" &
  CHILD_PID=$!
  wait "$CHILD_PID"
  EXIT_CODE=$?
  CHILD_PID=""

  if [ "$STOP_REQUESTED" -eq 1 ] || [ "$EXIT_CODE" -eq 0 ]; then
    echo "[NVBot] Berhenti dengan normal."
    break
  fi

  if [ "$EXIT_CODE" -eq 42 ]; then
    echo "[NVBot] Akun WhatsApp loggedOut. Hapus folder ./session lalu jalankan ./start.sh untuk pairing ulang."
    break
  fi

  END_TS="$(date +%s)"
  RUNTIME=$((END_TS - START_TS))
  if [ "$RUNTIME" -ge 60 ]; then
    BACKOFF=5
  fi

  echo "[NVBot] Keluar (kode $EXIT_CODE). Restart otomatis dalam ${BACKOFF} detik..." | tee -a "$LOG_FILE"
  sleep "$BACKOFF"
  BACKOFF=$((BACKOFF * 2))
  if [ "$BACKOFF" -gt 30 ]; then
    BACKOFF=30
  fi
done

if [ "$HAVE_WAKE_LOCK" -eq 1 ] && command -v termux-wake-unlock >/dev/null 2>&1; then
  termux-wake-unlock >/dev/null 2>&1 || true
fi
