# NVBot v3 (`novedia`)

Bot WhatsApp pengoptimal media **SWHD** (Status WA HD) yang dibangun ulang agar **jernih, ringan, dan aman di Termux HP RAM 2–3 GB**.

## Fitur Utama

- **Cek `ffprobe` & Auto-Kompres `< 64 MB`**: menganalisis durasi, resolusi, rotasi, dan audio sebelum encode. Bitrate & resolusi (1080p → 720p bila perlu) disesuaikan otomatis agar video selalu muat di bawah batas 64 MB Status WA. Video yang terlalu panjang ditolak lebih awal agar tidak membuang CPU HP.
- **SWHD Jernih (Menu 1)**: scaling `bicubic`, penyesuaian kontras/saturasi/gamma halus, dan luminance `unsharp` (ringan tanpa denoiser temporal berat) + metadata warna `bt709`.
- **SWHD Ringan (Menu 2)**: mode ultra-cepat tanpa filter enhance untuk HP sangat terbatas atau video panjang.
- **Watermark Diagonal Dinamis (`novedia`)**: ukuran teks & margin proporsional terhadap resolusi, serta kecepatan gerak diagonal mengikuti **durasi asli video** (≤ 30 detik: 1 lintasan mulus pojok kiri-atas → kanan-bawah; > 30 detik: bolak-balik diagonal halus). Foto memakai grid kecerahan 3×3 dengan kontras adaptif.
- **Auto-Hapus Berkas Sampah**: file di `./temp` langsung dihapus setiap tugas selesai, disapu total saat boot/shutdown, disapu berkala untuk file yatim, sesi menu kedaluwarsa dibersihkan otomatis, dan `./logs/nvbot.log` dipangkas otomatis (folder `./session` **tidak pernah** disentuh).
- **Aman untuk Termux HP Kentang**:
  - Supervisor ringan `start.sh` (pengganti PM2, hemat ~50–80 MB RAM) dengan `termux-wake-lock`, batas heap Node (`--max-old-space-size=384`), dan auto-restart *backoff*.
  - Guard sisa RAM & ruang disk sebelum menerima proses berat + batas streaming saat download.
  - Reconnect *exponential backoff* + cleanup socket lama + `keepAliveIntervalMs` lebih rapat (`18s`).
  - Zero nomor pribadi di kode — semua lewat `.env`.

## Instalasi 1 Perintah di VPS Ubuntu (Mode Aman Berdampingan)

Untuk VPS 1 vCPU / 1 GB RAM yang sudah menjalankan aplikasi lain, gunakan `setup-vps.sh`. Skrip ini **tidak menyentuh Node.js/FFmpeg yang sudah ada**, hanya memasang paket yang kurang (`imagemagick`, font DejaVu), dan mengunci NVBot lewat `systemd` (`Nice=19`, `CPUQuota=60%`, `MemoryMax=400M`):

```sh
git clone https://github.com/novmiuiai-cloud/NVBot.git /opt/NVBot && sh /opt/NVBot/setup-vps.sh
```

## Instalasi Minimal di Termux (1 Kali)

Pastikan repo berada di memori internal Termux (`~/NVBot`), **bukan** `/sdcard`.

Setelah repo diubah ke **Public**, jalankan 1 perintah pendek ini di Termux:

```sh
pkg install -y git && git clone https://github.com/novmiuiai-cloud/NVBot.git ~/NVBot && sh ~/NVBot/setup.sh
```

`setup.sh` otomatis akan:
1. Memasang `nodejs-lts`, `git`, `ffmpeg`, `imagemagick`, `libheif`, `ttf-dejavu`, dan `termux-api` (lalu membersihkan cache paket).
2. Memasang paket npm produksi (`--omit=dev`) dan membersihkan cache npm.
3. Membuat `.env` (meminta `NOMOR_BOT` sekali saja di terminal).
4. Menjalankan bot lewat `./start.sh` dan menampilkan **Pairing Code**.

### Tips Penting Android (Agar Tidak Delay)
- Set **Penggunaan Baterai → Tidak dibatasi (Unrestricted)** untuk Termux.
- **Kunci (Lock)** Termux di Recent Apps.
- Aktifkan opsi WiFi tetap menyala saat layar mati.

### Menjalankan Ulang / Update
```sh
sh ~/NVBot/start.sh
```
Untuk update ke commit terbaru:
```sh
git -C ~/NVBot pull && sh ~/NVBot/start.sh
```

## Pengujian Lokal
```sh
npm run check
npm test
```

## Catatan Keamanan Sebelum Mengubah Repo Jadi Public
Versi v3 ini sudah **bebas dari nomor telepon hardcoded**. Namun, **riwayat commit lama (v2.0.0)** di Git masih menyimpan nomor telepon lama. Jika tidak ingin nomor lama terlihat publik, pertimbangkan untuk membersihkan riwayat Git atau tetap menyimpan repo sebagai **Private**.
