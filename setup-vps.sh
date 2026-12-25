#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$SCRIPT_DIR"

if [ "$(id -u)" -ne 0 ]; then
  echo "[ERROR] Jalankan sebagai root (sudo sh setup-vps.sh)."
  exit 1
fi

echo "=== NVBot v3 — Setup VPS (Mode Aman Berdampingan) ==="

# 1. Cek dependensi tanpa menyentuh Node/FFmpeg yang sudah dipakai aplikasi lain.
NEED_APT=""
if ! command -v git >/dev/null 2>&1; then
  NEED_APT="$NEED_APT git"
fi
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  NEED_APT="$NEED_APT ffmpeg"
fi
if ! command -v magick >/dev/null 2>&1 && ! command -v convert >/dev/null 2>&1; then
  NEED_APT="$NEED_APT imagemagick"
fi
if [ ! -f /usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf ] && \
   [ ! -f /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf ] && \
   [ ! -f /usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf ]; then
  NEED_APT="$NEED_APT fonts-dejavu-core"
fi

if [ -n "$NEED_APT" ]; then
  echo "[1/5] Memasang paket yang belum ada saja:$NEED_APT"
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  # shellcheck disable=SC2086
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $NEED_APT
  apt-get clean >/dev/null 2>&1 || true
else
  echo "[1/5] Semua paket sistem sudah tersedia (tidak menyentuh paket NVEye)."
fi

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "[ERROR] Node.js >= 20 tidak ditemukan."
  exit 1
fi
NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "[ERROR] Node.js terdeteksi $("$NODE_BIN" -v), wajib >= v20."
  exit 1
fi
echo "  - Node: $("$NODE_BIN" -v) ($NODE_BIN)"
echo "  - FFmpeg: $(command -v ffmpeg)"
echo "  - ImageMagick: $(command -v magick || command -v convert || echo 'tidak')"

if ffmpeg -hide_banner -filters 2>/dev/null | grep -qw drawtext; then
  echo "  - Filter drawtext: OK"
else
  echo "  - [PERINGATAN] Filter drawtext tidak terdeteksi di ffmpeg."
fi

# 2. Instal npm ringan (tanpa optional/sharp).
echo "[2/5] Memasang dependensi Node.js (produksi, tanpa paket opsional berat)..."
if [ -f package-lock.json ]; then
  npm ci --omit=dev --omit=optional || npm install --omit=dev --omit=optional
else
  npm install --omit=dev --omit=optional
fi
npm cache clean --force >/dev/null 2>&1 || true

# 3. Siapkan .env aman untuk VPS 1 GB berdampingan dengan NVEye.
echo "[3/5] Menyiapkan .env..."
mkdir -p ./session ./temp ./logs
if [ ! -f .env ]; then
  cp .env.example .env
  sed -i "s/^BATAS_UKURAN_MB=.*/BATAS_UKURAN_MB=100/" .env
  sed -i "s/^FFMPEG_THREADS=.*/FFMPEG_THREADS=1/" .env
  sed -i "s/^FFMPEG_PRESET=.*/FFMPEG_PRESET=superfast/" .env
  sed -i "s/^TIMEOUT_VIDEO_DTK=.*/TIMEOUT_VIDEO_DTK=600/" .env
  sed -i "s/^MIN_DISK_BEBAS_MB=.*/MIN_DISK_BEBAS_MB=500/" .env
  sed -i "s/^MIN_RAM_BEBAS_MB=.*/MIN_RAM_BEBAS_MB=120/" .env

  if [ -t 0 ]; then
    printf "Masukkan NOMOR_BOT khusus NVBot (awalan 62, beda dari NVEye): "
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
  chmod 600 .env
else
  echo "  - .env sudah ada, dilewati."
fi

# 4. Pasang systemd service berprioritas rendah agar aplikasi utama tetap diutamakan.
echo "[4/5] Memasang layanan systemd 'nvbot'..."
SERVICE_FILE="/etc/systemd/system/nvbot.service"
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=NVBot v3 (novedia SWHD WhatsApp Bot)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${SCRIPT_DIR}
ExecStart=${NODE_BIN} ${SCRIPT_DIR}/index.js
Environment=NODE_OPTIONS=--max-old-space-size=256
Restart=always
RestartSec=10
RestartPreventExitStatus=42

# Prioritas rendah agar aplikasi utama selalu diutamakan, namun cukup lega untuk 4K
Nice=19
CPUWeight=20
CPUQuota=90%
IOWeight=20
MemoryHigh=450M
MemoryMax=650M

StandardOutput=journal
StandardError=journal
SyslogIdentifier=nvbot

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable nvbot >/dev/null 2>&1

if grep -q "^NOMOR_BOT=$" .env; then
  echo "[PERINGATAN] NOMOR_BOT masih kosong di .env."
  echo "Isi dulu: nano ${SCRIPT_DIR}/.env"
  echo "Lalu jalankan: systemctl start nvbot && journalctl -u nvbot -f"
  exit 0
fi

# 5. Jalankan & tampilkan log awal (termasuk Pairing Code).
echo "[5/5] Menyalakan NVBot..."
systemctl restart nvbot
sleep 8
echo "=== Log Awal NVBot ==="
journalctl -u nvbot -n 30 --no-pager || true
echo ""
echo "Perintah berguna:"
echo "  Lihat log live : journalctl -u nvbot -f"
echo "  Restart bot    : systemctl restart nvbot"
echo "  Stop bot       : systemctl stop nvbot"
echo "  Update repo    : git -C ${SCRIPT_DIR} pull && npm --prefix ${SCRIPT_DIR} ci --omit=dev --omit=optional && systemctl restart nvbot"
