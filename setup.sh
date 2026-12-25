#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$SCRIPT_DIR"

NO_START=0
if [ "${1:-}" = "--no-start" ]; then
  NO_START=1
fi

IS_TERMUX=0
if [ -n "${PREFIX:-}" ] && echo "$PREFIX" | grep -q "com.termux"; then
  IS_TERMUX=1
elif [ -d "/data/data/com.termux/files/usr" ]; then
  IS_TERMUX=1
fi

echo "=== NVBot v3 Setup ==="

if [ "$IS_TERMUX" -eq 1 ]; then
  echo "[1/5] Terdeteksi Termux. Memasang dependensi ringan..."
  case "$SCRIPT_DIR" in
    /sdcard/*|/storage/*)
      echo "[PERINGATAN] Repo berada di penyimpanan bersama (/sdcard atau /storage)."
      echo "Sangat disarankan pindahkan ke memori internal Termux (~/NVBot) agar tidak delay!"
      ;;
  esac

  pkg update -y
  pkg install -y nodejs-lts git ffmpeg imagemagick

  # Paket tambahan bersifat opsional agar setup tidak gagal di mirror lama.
  pkg install -y libheif || true
  pkg install -y ttf-dejavu || true
  pkg install -y termux-api || true

  echo "[INFO] Membersihkan cache paket Termux..."
  pkg clean >/dev/null 2>&1 || true
else
  echo "[1/5] Lingkungan Linux non-Termux terdeteksi."
  if command -v apt-get >/dev/null 2>&1 && [ "$(id -u)" -eq 0 ]; then
    apt-get update -y
    apt-get install -y nodejs npm git ffmpeg imagemagick fonts-dejavu-core || true
    apt-get clean >/dev/null 2>&1 || true
  else
    echo "[INFO] Lewati instalasi sistem otomatis (pastikan node>=20, ffmpeg, ffprobe, imagemagick sudah terpasang)."
  fi
fi

echo "[2/5] Mengecek binary media..."
for bin in node ffmpeg ffprobe; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "[ERROR] '$bin' belum terpasang."
    exit 1
  fi
done

if ffmpeg -hide_banner -filters 2>/dev/null | grep -qw drawtext; then
  echo "  - ffmpeg drawtext: OK"
else
  echo "  - [PERINGATAN] ffmpeg drawtext tidak terdeteksi."
fi

if command -v magick >/dev/null 2>&1; then
  echo "  - ImageMagick: OK (magick)"
elif command -v convert >/dev/null 2>&1; then
  echo "  - ImageMagick: OK (convert)"
else
  echo "  - [INFO] ImageMagick tidak ditemukan (foto HEIC/RAW butuh ImageMagick)."
fi

echo "[3/5] Memasang dependensi Node.js (produksi, tanpa paket opsional berat)..."
if [ -f package-lock.json ]; then
  npm ci --omit=dev --omit=optional || npm install --omit=dev --omit=optional
else
  npm install --omit=dev --omit=optional
fi
npm cache clean --force >/dev/null 2>&1 || true

echo "[4/5] Menyiapkan file konfigurasi .env..."
if [ ! -f .env ]; then
  cp .env.example .env
  if [ -t 0 ]; then
    printf "Masukkan NOMOR_BOT (awalan 62, tanpa +/spasi): "
    read -r INPUT_BOT
    INPUT_BOT="$(printf '%s' "$INPUT_BOT" | tr -cd '0-9')"
    if [ -n "$INPUT_BOT" ]; then
      sed -i "s/^NOMOR_BOT=.*/NOMOR_BOT=${INPUT_BOT}/" .env
    fi

    printf "Masukkan ADMIN_WA (opsional, enter untuk lewati): "
    read -r INPUT_ADMIN
    INPUT_ADMIN="$(printf '%s' "$INPUT_ADMIN" | tr -cd '0-9')"
    if [ -n "$INPUT_ADMIN" ]; then
      sed -i "s/^ADMIN_WA=.*/ADMIN_WA=${INPUT_ADMIN}/" .env
      sed -i "s/^ADMIN_TAMPIL=.*/ADMIN_TAMPIL=${INPUT_ADMIN}/" .env
    fi
  fi
  chmod 600 .env 2>/dev/null || true
else
  echo "  - .env sudah ada, dilewati."
fi

chmod +x setup.sh start.sh 2>/dev/null || true

echo "[5/5] Setup selesai!"
if [ "$NO_START" -eq 1 ]; then
  echo "Jalankan bot kapan saja dengan: ./start.sh"
  exit 0
fi

if grep -q "^NOMOR_BOT=$" .env; then
  echo "[PERINGATAN] NOMOR_BOT di .env masih kosong. Isi dulu dengan: nano .env"
  echo "Lalu jalankan: ./start.sh"
  exit 0
fi

exec sh "$SCRIPT_DIR/start.sh"
