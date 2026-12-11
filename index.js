'use strict';

// ============================================================================
// [AMAN DIEDIT MANUAL] BAGIAN 1: KONFIGURASI UTAMA NVBOT
// ============================================================================
const KONFIGURASI = {
  NAMA_BOT: 'NVBot',
  NOMOR_BOT: '628139344463', // Pairing Code, awalan 62 tanpa +/spasi
  ADMIN: {
    NOMOR_WA: '6283163333692',
    NOMOR_TAMPIL: '0831-6333-3692',
  },
  BATAS_UKURAN_MB: 200,
  BATAS_VIDEO_STORY_MB: 64,
  SWHD_KIRIM_DOKUMEN_JIKA_LEBIH_64MB: false,
  WATERMARK: {
    TEKS: 'NVBot',
    UKURAN_FONT: 10,
    WARNA: 'white',
    MARGIN_PX: 12,
    TARGET_KECERAHAN_FOTO: 215,
    JALUR_FONT_MANUAL: '',
  },
  FFMPEG: {
    PRESET: 'superfast',
    THREADS: '1',
    SCALE_FLAGS: 'bilinear',
    SWHD_CRF: '23',
    SWHD_RESOLUSI_MAKS: 1080,
    SWHD_FOTO_LEBAR_MAKS: 1440,
  },
  KONEKSI: {
    KEEP_ALIVE_MS: 25000,
    CONNECT_TIMEOUT_MS: 60000,
  },
  TIMEOUT_SESI_MENU_MENIT: 5,
  FOLDER_SESI: './session',
  FOLDER_TEMP: './temp',
};

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 2: IMPOR, KONSTANTA, & STATE
// ============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pipeline } = require('stream/promises');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage,
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const NodeCache = require('node-cache');
const pino = require('pino');

const EKSTENSI_VIDEO = new Set([
  '.mp4', '.mov', '.mkv', '.webm', '.avi', '.3gp', '.m4v', '.flv',
  '.ts', '.mts', '.m2ts', '.wmv', '.mpeg', '.mpg', '.ogv',
]);

const EKSTENSI_FOTO_STANDAR = new Set([
  '.jpg', '.jpeg', '.png', '.webp',
]);

const EKSTENSI_FOTO_KHUSUS = new Set([
  '.heic', '.heif', '.avif', '.tiff', '.tif', '.bmp',
  '.gif', '.dng', '.raw', '.ico', '.jfif', '.psd',
]);

const PERINTAH_MENU_GLOBAL = new Set(['menu', '!menu', '/menu', 'start', 'mulai']);

const sesiMenuPengguna = new Map();
const msgRetryCounterCache = new NodeCache();
const loggerBaileys = pino({ level: 'silent' });

let sedangMemprosesTugasBerat = false;
let timerPairing = null;
let timerReconnect = null;
let sedangReconnect = false;

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 3: UTILITAS SISTEM & EKSEKUSI BINER
// ============================================================================
function pastikanFolder(jalurFolder) {
  if (!fs.existsSync(jalurFolder)) {
    fs.mkdirSync(jalurFolder, { recursive: true });
  }
}

function hapusFileAman(daftarFile) {
  for (const file of daftarFile) {
    if (!file) continue;
    try {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    } catch (err) {
      console.error('[CLEANUP]', err.message);
    }
  }
}

function bersihkanFolderTempSaatBoot() {
  pastikanFolder(KONFIGURASI.FOLDER_TEMP);
  try {
    for (const nama of fs.readdirSync(KONFIGURASI.FOLDER_TEMP)) {
      const target = path.join(KONFIGURASI.FOLDER_TEMP, nama);
      fs.rmSync(target, { recursive: true, force: true });
    }
  } catch (err) {
    console.error('[BOOT-TEMP]', err.message);
  }
}

function cariJalurFont() {
  const kandidat = [
    KONFIGURASI.WATERMARK.JALUR_FONT_MANUAL,
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  ].filter(Boolean);

  for (const jalur of kandidat) {
    if (fs.existsSync(jalur)) return jalur;
  }
  return '';
}

function escapeDrawtext(teks) {
  return String(teks || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

function jalankanBiner(cmd, args, opsi = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { maxBuffer: 10 * 1024 * 1024, ...opsi },
      (err, stdout, stderr) => {
        if (err) {
          err.stderr = stderr;
          return reject(err);
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function bukaBungkusPesan(message) {
  let msg = message;
  while (msg) {
    if (msg.ephemeralMessage?.message) {
      msg = msg.ephemeralMessage.message;
    } else if (msg.viewOnceMessage?.message) {
      msg = msg.viewOnceMessage.message;
    } else if (msg.viewOnceMessageV2?.message) {
      msg = msg.viewOnceMessageV2.message;
    } else if (msg.documentWithCaptionMessage?.message) {
      msg = msg.documentWithCaptionMessage.message;
    } else {
      break;
    }
  }
  return msg || {};
}

function ambilTeksPesan(isiPesan) {
  if (isiPesan.conversation) return isiPesan.conversation.trim();
  if (isiPesan.extendedTextMessage?.text) return isiPesan.extendedTextMessage.text.trim();
  if (isiPesan.imageMessage?.caption) return isiPesan.imageMessage.caption.trim();
  if (isiPesan.videoMessage?.caption) return isiPesan.videoMessage.caption.trim();
  if (isiPesan.documentMessage?.caption) return isiPesan.documentMessage.caption.trim();
  return '';
}

function ambilUkuranFileByte(fileLength) {
  if (!fileLength) return 0;
  if (typeof fileLength === 'object' && typeof fileLength.toNumber === 'function') {
    return fileLength.toNumber();
  }
  return Number(fileLength) || 0;
}

function buatIdUnik() {
  return `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 4: ANALISA GRID 3x3 WATERMARK FOTO
// ============================================================================
async function pilihPosisiWatermarkFoto(jalurFoto) {
  const margin = KONFIGURASI.WATERMARK.MARGIN_PX;
  const targetLuma = KONFIGURASI.WATERMARK.TARGET_KECERAHAN_FOTO;

  const koordinatGrid = [
    { x: `${margin}`, y: `${margin}`, tengah: false },
    { x: '(w-tw)/2', y: `${margin}`, tengah: false },
    { x: `w-tw-${margin}`, y: `${margin}`, tengah: false },
    { x: `${margin}`, y: '(h-th)/2', tengah: false },
    { x: '(w-tw)/2', y: '(h-th)/2', tengah: true },
    { x: `w-tw-${margin}`, y: '(h-th)/2', tengah: false },
    { x: `${margin}`, y: `h-th-${margin}`, tengah: false },
    { x: '(w-tw)/2', y: `h-th-${margin}`, tengah: false },
    { x: `w-tw-${margin}`, y: `h-th-${margin}`, tengah: false },
  ];

  try {
    const { stdout } = await jalankanBiner(
      'ffmpeg',
      [
        '-v', 'error',
        '-threads', KONFIGURASI.FFMPEG.THREADS,
        '-i', jalurFoto,
        '-frames:v', '1',
        '-vf', 'scale=3:3:flags=area,format=gray',
        '-f', 'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer' }
    );

    if (!Buffer.isBuffer(stdout) || stdout.length < 9) {
      return { x: `w-tw-${margin}`, y: `h-th-${margin}`, alpha: 0.45 };
    }

    let indeksTerbaik = 8;
    let skorTerbaik = Infinity;
    let lumaTerbaik = 180;

    for (let i = 0; i < 9; i++) {
      const luma = stdout[i];
      let skor = Math.abs(luma - targetLuma);
      if (koordinatGrid[i].tengah) skor += 35;
      if (luma >= 253) skor += 25;

      if (skor < skorTerbaik) {
        skorTerbaik = skor;
        indeksTerbaik = i;
        lumaTerbaik = luma;
      }
    }

    const alpha = lumaTerbaik >= 230 ? 0.35 : lumaTerbaik <= 70 ? 0.42 : 0.48;
    return {
      x: koordinatGrid[indeksTerbaik].x,
      y: koordinatGrid[indeksTerbaik].y,
      alpha,
    };
  } catch (err) {
    console.error('[WM-GRID]', err.message);
    return { x: `w-tw-${margin}`, y: `h-th-${margin}`, alpha: 0.45 };
  }
}

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 5: MESIN PEMROSES SWHD (VIDEO & FOTO)
// ============================================================================
async function unduhDokumenKeDisk(sock, msg, tujuanPath) {
  const stream = await downloadMediaMessage(
    msg,
    'stream',
    {},
    {
      logger: loggerBaileys,
      reuploadRequest: sock.updateMediaMessage,
    }
  );
  await pipeline(stream, fs.createWriteStream(tujuanPath));
}

async function prosesSwhdVideo(inputPath, outputPath) {
  const maks = KONFIGURASI.FFMPEG.SWHD_RESOLUSI_MAKS;
  const flags = KONFIGURASI.FFMPEG.SCALE_FLAGS;
  const jalurFont = cariJalurFont();
  const wmTeks = escapeDrawtext(KONFIGURASI.WATERMARK.TEKS);
  const wmUkuran = KONFIGURASI.WATERMARK.UKURAN_FONT;
  const wmWarna = KONFIGURASI.WATERMARK.WARNA;
  const margin = KONFIGURASI.WATERMARK.MARGIN_PX;

  const filterSkala =
    `scale='if(lte(min(iw,ih),${maks}),trunc(iw/2)*2,if(lt(iw,ih),${maks},trunc(iw*${maks}/ih/2)*2))':` +
    `'if(lte(min(iw,ih),${maks}),trunc(ih/2)*2,if(lt(iw,ih),trunc(ih*${maks}/iw/2)*2,${maks}))':flags=${flags}`;

  const opsiFont = jalurFont ? `fontfile='${escapeDrawtext(jalurFont)}':` : '';
  const filterWatermark =
    `drawtext=${opsiFont}text='${wmTeks}':fontsize=${wmUkuran}:fontcolor=${wmWarna}@0.45:` +
    `shadowcolor=black@0.30:shadowx=1:shadowy=1:` +
    `x='${margin}+(w-tw-${margin * 2})*abs(mod(t/12,2)-1)':` +
    `y='${margin}+(h-th-${margin * 2})*abs(mod(t/16,2)-1)'`;

  const args = [
    '-y',
    '-v', 'error',
    '-threads', KONFIGURASI.FFMPEG.THREADS,
    '-i', inputPath,
    '-vf', `${filterSkala},${filterWatermark}`,
    '-c:v', 'libx264',
    '-preset', KONFIGURASI.FFMPEG.PRESET,
    '-crf', KONFIGURASI.FFMPEG.SWHD_CRF,
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '128k',
    '-movflags', '+faststart',
    outputPath,
  ];

  await jalankanBiner('ffmpeg', args);
}

async function konversiFotoViaMagick(inputPath, hasilPngPath) {
  await jalankanBiner('magick', [
    `${inputPath}[0]`,
    '-auto-orient',
    hasilPngPath,
  ]);
}

async function prosesFotoViaFfmpeg(sumberPath, outputPath) {
  const lebarMaks = KONFIGURASI.FFMPEG.SWHD_FOTO_LEBAR_MAKS;
  const flags = KONFIGURASI.FFMPEG.SCALE_FLAGS;
  const posisi = await pilihPosisiWatermarkFoto(sumberPath);
  const jalurFont = cariJalurFont();
  const wmTeks = escapeDrawtext(KONFIGURASI.WATERMARK.TEKS);
  const wmUkuran = KONFIGURASI.WATERMARK.UKURAN_FONT;
  const wmWarna = KONFIGURASI.WATERMARK.WARNA;

  const opsiFont = jalurFont ? `fontfile='${escapeDrawtext(jalurFont)}':` : '';
  const filterWatermark =
    `drawtext=${opsiFont}text='${wmTeks}':fontsize=${wmUkuran}:fontcolor=${wmWarna}@${posisi.alpha}:` +
    `shadowcolor=black@0.25:shadowx=1:shadowy=1:x='${posisi.x}':y='${posisi.y}'`;

  const vf = `scale='min(${lebarMaks},iw)':-2:flags=${flags},unsharp=3:3:0.5:3:3:0.0,${filterWatermark}`;

  const args = [
    '-y',
    '-v', 'error',
    '-threads', KONFIGURASI.FFMPEG.THREADS,
    '-i', sumberPath,
    '-frames:v', '1',
    '-vf', vf,
    '-q:v', '2',
    outputPath,
  ];

  await jalankanBiner('ffmpeg', args);
}

async function prosesSwhdFoto(inputPath, ekstensi, outputPath, daftarTemp) {
  if (EKSTENSI_FOTO_KHUSUS.has(ekstensi)) {
    const tempPng = path.join(KONFIGURASI.FOLDER_TEMP, `mgk_${buatIdUnik()}.png`);
    daftarTemp.push(tempPng);
    await konversiFotoViaMagick(inputPath, tempPng);
    await prosesFotoViaFfmpeg(tempPng, outputPath);
    return;
  }

  try {
    await prosesFotoViaFfmpeg(inputPath, outputPath);
  } catch (errFfmpeg) {
    console.error('[FOTO-FALLBACK-MAGICK]', errFfmpeg.message);
    const tempPng = path.join(KONFIGURASI.FOLDER_TEMP, `fb_${buatIdUnik()}.png`);
    daftarTemp.push(tempPng);
    await konversiFotoViaMagick(inputPath, tempPng);
    await prosesFotoViaFfmpeg(tempPng, outputPath);
  }
}

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 6: TEKS MENU & PANDUAN
// ============================================================================
function teksMenuUtama() {
  return [
    `*${KONFIGURASI.NAMA_BOT}*`,
    '',
    'Silakan pilih menu dengan membalas angka:',
    '1. SWHD (Optimasi Foto/Video Status WA)',
    '2. Bantuan & Kontak Admin',
    '',
    'Ketik *menu* kapan saja untuk kembali ke sini.',
  ].join('\n');
}

function teksMenuSwhd() {
  return [
    '*Menu 1 — SWHD*',
    '',
    'Kirim foto atau video kamu sebagai *Dokumen* (bukan dari galeri biasa) agar kualitas asli tetap terjaga.',
    '',
    `• Batas ukuran file masuk: ${KONFIGURASI.BATAS_UKURAN_MB} MB`,
    `• Batas hasil video Status WA: ${KONFIGURASI.BATAS_VIDEO_STORY_MB} MB`,
    '• Hasil dikirim bersih tanpa caption, siap diteruskan ke Status WA.',
    '',
    'Balas *0* untuk kembali ke Menu Utama.',
  ].join('\n');
}

function teksMenuBantuan() {
  return [
    '*Menu 2 — Bantuan*',
    '',
    '*Cara Pakai SWHD:*',
    '1. Masuk ke Menu 1 (SWHD).',
    '2. Tekan ikon klip/lampiran -> pilih *Dokumen*.',
    '3. Pilih foto atau video dari penyimpanan HP lalu kirim.',
    '4. Tunggu proses selesai, lalu teruskan hasilnya ke Status WA.',
    '',
    '*Navigasi:*',
    '• *menu* / *start* / *mulai* : Ke Menu Utama',
    '• *0* : Kembali 1 tingkat',
    `• Sesi otomatis reset jika tidak aktif ${KONFIGURASI.TIMEOUT_SESI_MENU_MENIT} menit.`,
    '',
    '*Kontak Admin:*',
    `${KONFIGURASI.ADMIN.NOMOR_TAMPIL}`,
    `https://wa.me/${KONFIGURASI.ADMIN.NOMOR_WA}`,
    '',
    'Balas *0* untuk kembali ke Menu Utama.',
  ].join('\n');
}

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 7: HANDLER PESAN & NAVIGASI SESI
// ============================================================================
function ambilSesiAktif(jid) {
  const data = sesiMenuPengguna.get(jid);
  if (!data) return null;
  const batasMs = KONFIGURASI.TIMEOUT_SESI_MENU_MENIT * 60 * 1000;
  if (Date.now() - data.terakhirAktif > batasMs) {
    sesiMenuPengguna.delete(jid);
    return null;
  }
  return data;
}

function setelSesi(jid, tahap) {
  sesiMenuPengguna.set(jid, {
    tahap,
    terakhirAktif: Date.now(),
  });
}

async function tanganiDokumenSwhd(sock, jid, msg, docMsg) {
  const namaFileAsli = docMsg.fileName || '';
  const ekstensi = path.extname(namaFileAsli).toLowerCase();
  const ukuranByte = ambilUkuranFileByte(docMsg.fileLength);
  const batasMasukByte = KONFIGURASI.BATAS_UKURAN_MB * 1024 * 1024;

  const adalahVideo = EKSTENSI_VIDEO.has(ekstensi);
  const adalahFoto = EKSTENSI_FOTO_STANDAR.has(ekstensi) || EKSTENSI_FOTO_KHUSUS.has(ekstensi);

  if (!adalahVideo && !adalahFoto) {
    await sock.sendMessage(jid, {
      text: 'Format dokumen tidak didukung. Kirim hanya file *foto* atau *video* sebagai Dokumen (bukan PDF, APK, ZIP, dll).\n\nBalas *0* untuk kembali ke Menu Utama.',
    });
    return;
  }

  if (ukuranByte > batasMasukByte) {
    await sock.sendMessage(jid, {
      text: `Ukuran file melebihi batas maksimal ${KONFIGURASI.BATAS_UKURAN_MB} MB. Silakan perkecil atau potong durasinya terlebih dahulu.`,
    });
    return;
  }

  if (sedangMemprosesTugasBerat) {
    await sock.sendMessage(jid, {
      text: 'Server sedang memproses file lain. Mohon tunggu sebentar lalu kirim ulang ya.',
    });
    return;
  }

  sedangMemprosesTugasBerat = true;
  const daftarTemp = [];
  const idTugas = buatIdUnik();

  try {
    pastikanFolder(KONFIGURASI.FOLDER_TEMP);
    await sock.sendMessage(jid, {
      text: adalahVideo
        ? 'Video diterima. Sedang diproses ke format SWHD, mohon tunggu...'
        : 'Foto diterima. Sedang diproses ke format SWHD, mohon tunggu...',
    });

    const inputPath = path.join(KONFIGURASI.FOLDER_TEMP, `in_${idTugas}${ekstensi}`);
    daftarTemp.push(inputPath);
    await unduhDokumenKeDisk(sock, msg, inputPath);

    const ukuranAktual = fs.statSync(inputPath).size;
    if (ukuranAktual > batasMasukByte) {
      await sock.sendMessage(jid, {
        text: `Ukuran file melebihi batas maksimal ${KONFIGURASI.BATAS_UKURAN_MB} MB.`,
      });
      return;
    }

    if (adalahVideo) {
      const outputPath = path.join(KONFIGURASI.FOLDER_TEMP, `out_${idTugas}.mp4`);
      daftarTemp.push(outputPath);

      await prosesSwhdVideo(inputPath, outputPath);

      const ukuranHasilByte = fs.statSync(outputPath).size;
      const batasStoryByte = KONFIGURASI.BATAS_VIDEO_STORY_MB * 1024 * 1024;

      if (ukuranHasilByte > batasStoryByte) {
        if (KONFIGURASI.SWHD_KIRIM_DOKUMEN_JIKA_LEBIH_64MB) {
          await sock.sendMessage(jid, {
            document: { url: outputPath },
            mimetype: 'video/mp4',
            fileName: `SWHD_${idTugas}.mp4`,
          });
        } else {
          const ukuranMb = (ukuranHasilByte / (1024 * 1024)).toFixed(1);
          await sock.sendMessage(jid, {
            text: `Hasil video berukuran ${ukuranMb} MB (melebihi batas ${KONFIGURASI.BATAS_VIDEO_STORY_MB} MB untuk Status WA). Silakan potong durasi video menjadi lebih pendek lalu kirim ulang.`,
          });
          return;
        }
      } else {
        await sock.sendMessage(jid, {
          video: { url: outputPath },
          mimetype: 'video/mp4',
        });
      }

      await sock.sendMessage(jid, {
        text: 'Selesai! Video di atas siap langsung diteruskan ke Status WA.\n\nKirim dokumen lain untuk lanjut, atau balas *0* untuk kembali ke Menu Utama.',
      });
    } else {
      const outputPath = path.join(KONFIGURASI.FOLDER_TEMP, `out_${idTugas}.jpg`);
      daftarTemp.push(outputPath);

      await prosesSwhdFoto(inputPath, ekstensi, outputPath, daftarTemp);

      await sock.sendMessage(jid, {
        image: { url: outputPath },
        mimetype: 'image/jpeg',
      });

      await sock.sendMessage(jid, {
        text: 'Selesai! Foto di atas siap langsung diteruskan ke Status WA.\n\nKirim dokumen lain untuk lanjut, atau balas *0* untuk kembali ke Menu Utama.',
      });
    }
  } catch (err) {
    console.error('[SWHD-ERROR]', err);
    await sock.sendMessage(jid, {
      text: 'Maaf, file gagal diproses. Pastikan file tidak rusak dan coba kirim ulang beberapa saat lagi.',
    });
  } finally {
    hapusFileAman(daftarTemp);
    sedangMemprosesTugasBerat = false;
  }
}

async function tanganiPesanMasuk(sock, msg) {
  if (!msg.message || msg.key.fromMe) return;

  const jid = msg.key.remoteJid || '';
  if (!jid || jid === 'status@broadcast' || jid.endsWith('@g.us') || jid.endsWith('@newsletter')) {
    return;
  }

  const isiPesan = bukaBungkusPesan(msg.message);
  const teks = ambilTeksPesan(isiPesan);
  const teksLower = teks.toLowerCase();

  if (PERINTAH_MENU_GLOBAL.has(teksLower)) {
    setelSesi(jid, 'UTAMA');
    await sock.sendMessage(jid, { text: teksMenuUtama() });
    return;
  }

  const sesi = ambilSesiAktif(jid);
  if (!sesi) {
    setelSesi(jid, 'UTAMA');
    await sock.sendMessage(jid, { text: teksMenuUtama() });
    return;
  }

  sesi.terakhirAktif = Date.now();

  if (teksLower === '0') {
    setelSesi(jid, 'UTAMA');
    await sock.sendMessage(jid, { text: teksMenuUtama() });
    return;
  }

  if (sesi.tahap === 'UTAMA') {
    if (teksLower === '1') {
      setelSesi(jid, 'SWHD');
      await sock.sendMessage(jid, { text: teksMenuSwhd() });
      return;
    }
    if (teksLower === '2') {
      setelSesi(jid, 'BANTUAN');
      await sock.sendMessage(jid, { text: teksMenuBantuan() });
      return;
    }
    await sock.sendMessage(jid, { text: teksMenuUtama() });
    return;
  }

  if (sesi.tahap === 'BANTUAN') {
    await sock.sendMessage(jid, { text: teksMenuBantuan() });
    return;
  }

  if (sesi.tahap === 'SWHD') {
    if (isiPesan.documentMessage) {
      await tanganiDokumenSwhd(sock, jid, msg, isiPesan.documentMessage);
      return;
    }

    if (isiPesan.imageMessage || isiPesan.videoMessage) {
      await sock.sendMessage(jid, {
        text: 'Mohon kirim foto/video sebagai *Dokumen* (bukan kirim langsung dari galeri) agar kualitas asli tetap utuh.\n\nBalas *0* untuk kembali ke Menu Utama.',
      });
      return;
    }

    await sock.sendMessage(jid, { text: teksMenuSwhd() });
  }
}

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 8: KONEKSI BAILEYS & PAIRING CODE
// ============================================================================
async function mulaiBot() {
  pastikanFolder(KONFIGURASI.FOLDER_SESI);
  pastikanFolder(KONFIGURASI.FOLDER_TEMP);

  const { state, saveCreds } = await useMultiFileAuthState(KONFIGURASI.FOLDER_SESI);

  let version = [2, 3000, 1015901307];
  try {
    const infoVersi = await fetchLatestBaileysVersion();
    if (infoVersi?.version) version = infoVersi.version;
  } catch (err) {
    console.error('[VERSI-BAILEYS]', err.message);
  }

  const sock = makeWASocket({
    version,
    logger: loggerBaileys,
    printQRInTerminal: false,
    auth: state,
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    keepAliveIntervalMs: KONFIGURASI.KONEKSI.KEEP_ALIVE_MS,
    connectTimeoutMs: KONFIGURASI.KONEKSI.CONNECT_TIMEOUT_MS,
    msgRetryCounterCache,
  });

  sock.ev.on('creds.update', saveCreds);

  if (!sock.authState.creds.registered) {
    if (timerPairing) clearTimeout(timerPairing);
    timerPairing = setTimeout(async () => {
      try {
        const nomorBersih = KONFIGURASI.NOMOR_BOT.replace(/\D/g, '');
        const kode = await sock.requestPairingCode(nomorBersih);
        const kodeFormat = kode?.match(/.{1,4}/g)?.join('-') || kode;
        console.log('========================================');
        console.log(`[PAIRING CODE ${KONFIGURASI.NAMA_BOT}] : ${kodeFormat}`);
        console.log('========================================');
      } catch (err) {
        console.error('[PAIRING-ERROR]', err.message);
      }
    }, 3500);
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
      if (timerPairing) {
        clearTimeout(timerPairing);
        timerPairing = null;
      }
      sedangReconnect = false;
      console.log(`[${KONFIGURASI.NAMA_BOT}] Terhubung ke WhatsApp!`);
    }

    if (connection === 'close') {
      if (timerPairing) {
        clearTimeout(timerPairing);
        timerPairing = null;
      }

      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      const perluReconnect = statusCode !== DisconnectReason.loggedOut;
      console.error(`[KONEKSI] Terputus (kode: ${statusCode}). Reconnect: ${perluReconnect}`);

      if (perluReconnect && !sedangReconnect) {
        sedangReconnect = true;
        if (timerReconnect) clearTimeout(timerReconnect);
        timerReconnect = setTimeout(() => {
          sedangReconnect = false;
          mulaiBot().catch((err) => console.error('[RECONNECT-ERROR]', err));
        }, 4000);
      } else if (!perluReconnect) {
        console.error('[SESI] Akun loggedOut. Hapus folder sesi secara manual jika ingin pairing ulang.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        await tanganiPesanMasuk(sock, msg);
      } catch (err) {
        console.error('[MSG-ERROR]', err);
      }
    }
  });
}

// ============================================================================
// [JANGAN DIEDIT SEMBARANGAN] BAGIAN 9: INISIALISASI & PENANGANAN ERROR GLOBAL
// ============================================================================
process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT-EXCEPTION]', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED-REJECTION]', reason);
});

bersihkanFolderTempSaatBoot();
mulaiBot().catch((err) => {
  console.error('[BOOT-ERROR]', err);
});
