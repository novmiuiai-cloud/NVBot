'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Transform } = require('stream');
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

const { loadDotEnv, loadConfig } = require('./src/config');
const {
  pastikanFolder,
  hapusFileAman,
  bersihkanFolderTempTotal,
  ambilDiskBebasMB,
  ambilRamBebasMB,
  buatJadwalGC,
} = require('./src/cleanup');
const {
  cekPrasyaratSistem,
  klasifikasiDokumen,
  prosesSwhdVideo,
  prosesSwhdFoto,
} = require('./src/media');
const {
  teksMenuUtama,
  teksMenuSwhd,
  teksMenuBantuan,
} = require('./src/messages');

loadDotEnv();
const config = loadConfig();

const PERINTAH_MENU_GLOBAL = new Set(['menu', '!menu', '/menu', 'start', 'mulai']);
const EXIT_LOGGED_OUT = 42;
const BACKOFF_RECONNECT_MS = [4000, 8000, 15000, 30000, 60000];
const FALLBACK_VERSION_FILE = path.join(config.FOLDER_SESI, '.wa_version.json');

const sesiMenuPengguna = new Map();
const msgRetryCounterCache = new NodeCache({ stdTTL: 600, checkperiod: 120 });
const loggerBaileys = pino({ level: 'silent' });

let activeSock = null;
let sedangMemprosesTugasBerat = false;
let fileTempAktif = [];
let timerPairing = null;
let timerReconnect = null;
let timerGC = null;
let sedangReconnect = false;
let percobaanReconnect = 0;
let sedangShutdown = false;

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

function apakahErrorJaringan(err) {
  const teks = `${err?.code || ''} ${err?.message || ''}`.toLowerCase();
  return /enotfound|econnreset|etimedout|eai_again|socket|network|connection closed|timed out|stream errored/.test(teks);
}

function bacaCacheVersiWA() {
  try {
    if (!fs.existsSync(FALLBACK_VERSION_FILE)) return null;
    const data = JSON.parse(fs.readFileSync(FALLBACK_VERSION_FILE, 'utf8'));
    if (Array.isArray(data?.version) && data.version.length === 3) {
      return data.version;
    }
  } catch (_) {}
  return null;
}

function simpanCacheVersiWA(version) {
  try {
    pastikanFolder(config.FOLDER_SESI);
    fs.writeFileSync(FALLBACK_VERSION_FILE, JSON.stringify({ version, ts: Date.now() }));
  } catch (_) {}
}

async function ambilVersiBaileys() {
  const cached = bacaCacheVersiWA();
  try {
    const info = await fetchLatestBaileysVersion();
    if (Array.isArray(info?.version) && info.version.length === 3) {
      simpanCacheVersiWA(info.version);
      return info.version;
    }
  } catch (err) {
    console.error('[VERSI-BAILEYS]', err.message);
  }
  return cached || [2, 3000, 1025190524];
}

function buatStreamBatasUkuran(batasByte) {
  let terkumpul = 0;
  return new Transform({
    transform(chunk, _enc, cb) {
      terkumpul += chunk.length;
      if (terkumpul > batasByte) {
        const err = new Error('FILE_TOO_LARGE_STREAM');
        err.code = 'FILE_TOO_LARGE_STREAM';
        return cb(err);
      }
      cb(null, chunk);
    },
  });
}

async function unduhDokumenKeDisk(sock, msg, tujuanPath, batasByte) {
  const stream = await downloadMediaMessage(
    msg,
    'stream',
    {},
    {
      logger: loggerBaileys,
      reuploadRequest: sock.updateMediaMessage,
    }
  );
  const limiter = buatStreamBatasUkuran(batasByte);
  await pipeline(stream, limiter, fs.createWriteStream(tujuanPath));
}

function ambilSesiAktif(jid) {
  const data = sesiMenuPengguna.get(jid);
  if (!data) return null;
  const batasMs = config.TIMEOUT_SESI_MENU_MENIT * 60 * 1000;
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

async function kirimPesanAman(sock, jid, payload) {
  try {
    await sock.sendMessage(jid, payload);
  } catch (err) {
    console.error('[SEND-RETRY]', err.message);
    if (!apakahErrorJaringan(err)) throw err;
    await new Promise((r) => setTimeout(r, 2000));
    await sock.sendMessage(jid, payload);
  }
}

async function tanganiDokumenSwhd(sock, jid, msg, docMsg, modeEnhance) {
  const klasifikasi = klasifikasiDokumen(docMsg.fileName || '', docMsg.mimetype || '');
  if (!klasifikasi.jenis) {
    await kirimPesanAman(sock, jid, {
      text: 'Format dokumen tidak didukung. Kirim hanya file *foto* atau *video* sebagai Dokumen (bukan PDF, APK, ZIP, dll).\n\nBalas *0* untuk kembali ke Menu Utama.',
    });
    return;
  }

  const ukuranByte = ambilUkuranFileByte(docMsg.fileLength);
  const batasMasukByte = config.BATAS_UKURAN_MB * 1024 * 1024;
  if (ukuranByte > batasMasukByte) {
    await kirimPesanAman(sock, jid, {
      text: `Ukuran file melebihi batas maksimal ${config.BATAS_UKURAN_MB} MB. Silakan perkecil atau potong durasinya terlebih dahulu.`,
    });
    return;
  }

  if (sedangMemprosesTugasBerat) {
    await kirimPesanAman(sock, jid, {
      text: 'HP/server sedang memproses file lain. Mohon tunggu sebentar lalu kirim ulang ya.',
    });
    return;
  }

  const diskBebasMB = ambilDiskBebasMB(config.FOLDER_TEMP);
  if (diskBebasMB !== null && diskBebasMB < config.GUARD.MIN_DISK_BEBAS_MB) {
    await kirimPesanAman(sock, jid, {
      text: 'Ruang penyimpanan sementara hampir penuh. Mohon coba lagi beberapa saat lagi.',
    });
    console.error(`[GUARD-DISK] Sisa disk ${diskBebasMB} MB < ${config.GUARD.MIN_DISK_BEBAS_MB} MB`);
    return;
  }

  const ramBebasMB = ambilRamBebasMB();
  if (ramBebasMB !== null && ramBebasMB < config.GUARD.MIN_RAM_BEBAS_MB) {
    await kirimPesanAman(sock, jid, {
      text: 'Memori HP sedang padat. Tunggu sebentar lalu kirim ulang ya.',
    });
    console.error(`[GUARD-RAM] Sisa RAM ${ramBebasMB} MB < ${config.GUARD.MIN_RAM_BEBAS_MB} MB`);
    return;
  }

  sedangMemprosesTugasBerat = true;
  const daftarTemp = [];
  fileTempAktif = daftarTemp;
  const idTugas = buatIdUnik();

  try {
    pastikanFolder(config.FOLDER_TEMP);
    const labelMode = modeEnhance ? 'SWHD Jernih' : 'SWHD Ringan';
    await kirimPesanAman(sock, jid, {
      text: klasifikasi.jenis === 'video'
        ? `Video diterima. Sedang diproses ke *${labelMode}*, mohon tunggu...`
        : `Foto diterima. Sedang diproses ke *${labelMode}*, mohon tunggu...`,
    });

    const inputPath = path.join(config.FOLDER_TEMP, `in_${idTugas}${klasifikasi.ekstensi}`);
    daftarTemp.push(inputPath);
    await unduhDokumenKeDisk(sock, msg, inputPath, batasMasukByte);

    if (klasifikasi.jenis === 'video') {
      const outputPath = path.join(config.FOLDER_TEMP, `out_${idTugas}.mp4`);
      daftarTemp.push(outputPath);

      const hasil = await prosesSwhdVideo({
        inputPath,
        outputPath,
        config,
        enhance: modeEnhance,
        daftarTemp,
      });

      const batasStoryByte = config.BATAS_VIDEO_STORY_MB * 1024 * 1024;
      if (hasil.ukuranHasil > batasStoryByte) {
        if (config.SWHD_KIRIM_DOKUMEN_JIKA_LEBIH) {
          await kirimPesanAman(sock, jid, {
            document: { url: outputPath },
            mimetype: 'video/mp4',
            fileName: `SWHD_${idTugas}.mp4`,
          });
        } else {
          const ukuranMb = (hasil.ukuranHasil / (1024 * 1024)).toFixed(1);
          await kirimPesanAman(sock, jid, {
            text: `Hasil video masih ${ukuranMb} MB (melebihi batas ${config.BATAS_VIDEO_STORY_MB} MB Story WA). Silakan potong durasi video lebih pendek lalu kirim ulang.`,
          });
          return;
        }
      } else {
        await kirimPesanAman(sock, jid, {
          video: { url: outputPath },
          mimetype: 'video/mp4',
        });
      }

      const infoUkuran = (hasil.ukuranHasil / (1024 * 1024)).toFixed(1);
      const catatan = hasil.dikompresUlang
        ? ` (otomatis dikompres ke ${infoUkuran} MB agar muat Story WA)`
        : ` (${infoUkuran} MB)`;

      await kirimPesanAman(sock, jid, {
        text: `Selesai! Video di atas siap langsung diteruskan ke Status WA${catatan}.\n\nKirim dokumen lain untuk lanjut, atau balas *0* untuk ke Menu Utama.`,
      });
    } else {
      const outputPath = path.join(config.FOLDER_TEMP, `out_${idTugas}.jpg`);
      daftarTemp.push(outputPath);

      await prosesSwhdFoto({
        inputPath,
        fotoKhusus: klasifikasi.fotoKhusus,
        outputPath,
        config,
        enhance: modeEnhance,
        daftarTemp,
      });

      await kirimPesanAman(sock, jid, {
        image: { url: outputPath },
        mimetype: 'image/jpeg',
      });

      await kirimPesanAman(sock, jid, {
        text: 'Selesai! Foto di atas siap langsung diteruskan ke Status WA.\n\nKirim dokumen lain untuk lanjut, atau balas *0* untuk ke Menu Utama.',
      });
    }
  } catch (err) {
    console.error('[SWHD-ERROR]', err.message);

    if (err.code === 'FILE_TOO_LARGE_STREAM') {
      await kirimPesanAman(sock, jid, {
        text: `Ukuran file melebihi batas maksimal ${config.BATAS_UKURAN_MB} MB.`,
      });
    } else if (err.userMessage) {
      await kirimPesanAman(sock, jid, { text: err.userMessage });
    } else if (err.killed || err.signal === 'SIGKILL') {
      await kirimPesanAman(sock, jid, {
        text: 'Proses melebihi batas waktu aman agar HP tidak panas/hang. Coba kirim video yang lebih pendek atau pilih Menu *2* (SWHD Ringan).',
      });
    } else if (apakahErrorJaringan(err)) {
      await kirimPesanAman(sock, jid, {
        text: 'Koneksi sedang tidak stabil saat mengunduh/mengirim file. Coba kirim ulang beberapa saat lagi.',
      });
    } else {
      await kirimPesanAman(sock, jid, {
        text: 'Maaf, file gagal diproses. Pastikan file tidak rusak dan coba kirim ulang.',
      });
    }
  } finally {
    hapusFileAman(daftarTemp);
    fileTempAktif = [];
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
    await kirimPesanAman(sock, jid, { text: teksMenuUtama(config) });
    return;
  }

  const sesi = ambilSesiAktif(jid);
  if (!sesi) {
    setelSesi(jid, 'UTAMA');
    await kirimPesanAman(sock, jid, { text: teksMenuUtama(config) });
    return;
  }

  sesi.terakhirAktif = Date.now();

  if (teksLower === '0') {
    setelSesi(jid, 'UTAMA');
    await kirimPesanAman(sock, jid, { text: teksMenuUtama(config) });
    return;
  }

  if (sesi.tahap === 'UTAMA') {
    if (teksLower === '1') {
      setelSesi(jid, 'SWHD_ENHANCE');
      await kirimPesanAman(sock, jid, { text: teksMenuSwhd(config, true) });
      return;
    }
    if (teksLower === '2') {
      setelSesi(jid, 'SWHD_RINGAN');
      await kirimPesanAman(sock, jid, { text: teksMenuSwhd(config, false) });
      return;
    }
    if (teksLower === '3') {
      setelSesi(jid, 'BANTUAN');
      await kirimPesanAman(sock, jid, { text: teksMenuBantuan(config) });
      return;
    }
    await kirimPesanAman(sock, jid, { text: teksMenuUtama(config) });
    return;
  }

  if (sesi.tahap === 'BANTUAN') {
    await kirimPesanAman(sock, jid, { text: teksMenuBantuan(config) });
    return;
  }

  if (sesi.tahap === 'SWHD_ENHANCE' || sesi.tahap === 'SWHD_RINGAN') {
    const modeEnhance = sesi.tahap === 'SWHD_ENHANCE';

    if (isiPesan.documentMessage) {
      await tanganiDokumenSwhd(sock, jid, msg, isiPesan.documentMessage, modeEnhance);
      return;
    }

    if (isiPesan.imageMessage || isiPesan.videoMessage) {
      await kirimPesanAman(sock, jid, {
        text: 'Mohon kirim foto/video sebagai *Dokumen* (bukan kirim langsung dari galeri) agar kualitas asli tetap utuh.\n\nBalas *0* untuk kembali ke Menu Utama.',
      });
      return;
    }

    await kirimPesanAman(sock, jid, { text: teksMenuSwhd(config, modeEnhance) });
  }
}

function bersihkanSocketLama() {
  if (timerPairing) {
    clearTimeout(timerPairing);
    timerPairing = null;
  }
  if (!activeSock) return;

  try {
    activeSock.ev.removeAllListeners();
  } catch (_) {}
  try {
    activeSock.ws?.close();
  } catch (_) {}
  activeSock = null;
}

function jadwalkanReconnect() {
  if (sedangShutdown || sedangReconnect) return;
  sedangReconnect = true;

  const idx = Math.min(percobaanReconnect, BACKOFF_RECONNECT_MS.length - 1);
  const jedaMs = BACKOFF_RECONNECT_MS[idx];
  percobaanReconnect += 1;

  console.error(`[KONEKSI] Reconnect dalam ${jedaMs / 1000} detik (percobaan #${percobaanReconnect})...`);
  if (timerReconnect) clearTimeout(timerReconnect);
  timerReconnect = setTimeout(() => {
    sedangReconnect = false;
    mulaiBot().catch((err) => {
      console.error('[RECONNECT-ERROR]', err.message);
      jadwalkanReconnect();
    });
  }, jedaMs);
}

async function mulaiBot() {
  if (sedangShutdown) return;

  pastikanFolder(config.FOLDER_SESI);
  pastikanFolder(config.FOLDER_TEMP);
  pastikanFolder(config.FOLDER_LOGS);

  bersihkanSocketLama();

  const { state, saveCreds } = await useMultiFileAuthState(config.FOLDER_SESI);
  const version = await ambilVersiBaileys();

  const sock = makeWASocket({
    version,
    logger: loggerBaileys,
    printQRInTerminal: false,
    auth: state,
    browser: ['Ubuntu', 'Chrome', '20.0.04'],
    keepAliveIntervalMs: config.KONEKSI.KEEP_ALIVE_MS,
    connectTimeoutMs: config.KONEKSI.CONNECT_TIMEOUT_MS,
    defaultQueryTimeoutMs: 30000,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    msgRetryCounterCache,
  });
  activeSock = sock;

  sock.ev.on('creds.update', saveCreds);

  if (!sock.authState.creds.registered) {
    if (!config.NOMOR_BOT) {
      console.error('[CONFIG] NOMOR_BOT belum diisi di .env. Jalankan ./setup.sh atau isi .env terlebih dahulu.');
      process.exit(1);
    }

    timerPairing = setTimeout(async () => {
      if (sedangShutdown || activeSock !== sock) return;
      try {
        const kode = await sock.requestPairingCode(config.NOMOR_BOT);
        const kodeFormat = kode?.match(/.{1,4}/g)?.join('-') || kode;
        console.log('========================================');
        console.log(`[PAIRING CODE ${config.NAMA_BOT}] : ${kodeFormat}`);
        console.log('Masukkan di WhatsApp: Perangkat tertaut -> Tautkan dengan nomor telepon');
        console.log('========================================');
      } catch (err) {
        console.error('[PAIRING-ERROR]', err.message);
      }
    }, 5000);
  }

  sock.ev.on('connection.update', (update) => {
    if (activeSock !== sock) return;
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
      if (timerPairing) {
        clearTimeout(timerPairing);
        timerPairing = null;
      }
      sedangReconnect = false;
      percobaanReconnect = 0;
      console.log(`[${config.NAMA_BOT}] Terhubung ke WhatsApp! (Termux: ${config.TERMUX ? 'ya' : 'tidak'})`);
    }

    if (connection === 'close') {
      if (timerPairing) {
        clearTimeout(timerPairing);
        timerPairing = null;
      }

      if (sedangShutdown) return;

      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      if (statusCode === DisconnectReason.loggedOut) {
        console.error('[SESI] Akun loggedOut. Hapus folder ./session lalu jalankan ulang untuk pairing baru.');
        bersihkanSocketLama();
        process.exit(EXIT_LOGGED_OUT);
      }

      console.error(`[KONEKSI] Terputus (kode: ${statusCode ?? 'unknown'}).`);
      jadwalkanReconnect();
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify' || activeSock !== sock) return;
    for (const msg of messages) {
      try {
        await tanganiPesanMasuk(sock, msg);
      } catch (err) {
        console.error('[MSG-ERROR]', err.message);
      }
    }
  });
}

function shutdown(signal, exitCode = 0) {
  if (sedangShutdown) return;
  sedangShutdown = true;
  console.log(`[SHUTDOWN] Menerima ${signal}, membersihkan file sementara...`);

  if (timerGC) clearInterval(timerGC);
  if (timerReconnect) clearTimeout(timerReconnect);
  bersihkanSocketLama();
  hapusFileAman(fileTempAktif);
  bersihkanFolderTempTotal(config.FOLDER_TEMP);

  process.exit(exitCode);
}

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));

process.on('uncaughtException', (err) => {
  console.error('[UNCAUGHT-EXCEPTION]', err);
  hapusFileAman(fileTempAktif);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[UNHANDLED-REJECTION]', reason);
});

async function boot() {
  const dihapus = bersihkanFolderTempTotal(config.FOLDER_TEMP);
  if (dihapus > 0) console.log(`[BOOT] Membersihkan ${dihapus} berkas sampah lama di ./temp.`);

  const cek = await cekPrasyaratSistem(config);
  console.log(
    `[CEK] ffmpeg=${cek.ffmpeg} ffprobe=${cek.ffprobe} drawtext=${cek.drawtext} magick=${cek.magickCmd || 'tidak'} font=${cek.fontPath ? path.basename(cek.fontPath) : 'default'}`
  );
  if (!cek.ffmpeg || !cek.ffprobe) {
    console.error('[BOOT] ffmpeg/ffprobe wajib terpasang! Jalankan ./setup.sh untuk memasang dependensi.');
    process.exit(1);
  }
  if (!cek.drawtext) {
    console.warn('[BOOT] Peringatan: filter drawtext tidak terdeteksi di ffmpeg, watermark teks bisa gagal.');
  }

  timerGC = buatJadwalGC({
    config,
    sesiMap: sesiMenuPengguna,
    sedangSibuk: () => sedangMemprosesTugasBerat,
  });

  await mulaiBot();
}

boot().catch((err) => {
  console.error('[BOOT-ERROR]', err);
  process.exit(1);
});
