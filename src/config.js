'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Parser .env ringan tanpa dependensi tambahan (hemat RAM di Termux).
 * Tidak menimpa environment variable yang sudah diset di shell.
 */
function parseEnvContent(content) {
  const result = {};
  const lines = String(content || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;

    const key = line.slice(0, eqIdx).trim();
    if (!key) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    result[key] = value;
  }

  return result;
}

function loadDotEnv(envPath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(envPath)) return false;
  try {
    const content = fs.readFileSync(envPath, 'utf8');
    const parsed = parseEnvContent(content);
    for (const [key, value] of Object.entries(parsed)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
    return true;
  } catch (err) {
    console.error('[ENV]', err.message);
    return false;
  }
}

function toInt(val, fallback, min = -Infinity, max = Infinity) {
  const n = Number.parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toFloat(val, fallback, min = -Infinity, max = Infinity) {
  const n = Number.parseFloat(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toBool(val, fallback) {
  if (val === undefined || val === '') return fallback;
  const s = String(val).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 'ya'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', 'tidak'].includes(s)) return false;
  return fallback;
}

function cleanPhone(val) {
  return String(val || '').replace(/\D/g, '');
}

function isTermuxEnv(env = process.env) {
  return Boolean(
    (env.PREFIX && env.PREFIX.includes('com.termux')) ||
      env.TERMUX_VERSION ||
      fs.existsSync('/data/data/com.termux/files/usr')
  );
}

function loadConfig(env = process.env) {
  const termux = isTermuxEnv(env);
  const batasStory = toInt(env.BATAS_VIDEO_STORY_MB, 62, 10, 64);
  const targetStoryDefault = Math.max(10, Math.min(batasStory - 2, 58));

  return {
    TERMUX: termux,
    NAMA_BOT: (env.NAMA_BOT || 'novedia').trim(),
    NOMOR_BOT: cleanPhone(env.NOMOR_BOT),
    ADMIN: {
      NOMOR_WA: cleanPhone(env.ADMIN_WA),
      NOMOR_TAMPIL: (env.ADMIN_TAMPIL || '').trim(),
    },
    BATAS_UKURAN_MB: toInt(env.BATAS_UKURAN_MB, 120, 10, 500),
    BATAS_VIDEO_STORY_MB: batasStory,
    TARGET_VIDEO_STORY_MB: toInt(env.TARGET_VIDEO_STORY_MB, targetStoryDefault, 8, batasStory),
    SWHD_KIRIM_DOKUMEN_JIKA_LEBIH: toBool(env.SWHD_KIRIM_DOKUMEN_JIKA_LEBIH, false),
    WATERMARK: {
      TEKS: (env.WATERMARK_TEXT || 'novedia').trim() || 'novedia',
      OPACITY: toFloat(env.WATERMARK_OPACITY, 0.25, 0.05, 1.0),
      JALUR_FONT_MANUAL: (env.WATERMARK_FONT_PATH || '').trim(),
    },
    FFMPEG: {
      PRESET: (env.FFMPEG_PRESET || 'superfast').trim(),
      THREADS: String(toInt(env.FFMPEG_THREADS, 1, 0, 8)),
      SWHD_RESOLUSI_MAKS: toInt(env.SWHD_RESOLUSI_MAKS, 1080, 480, 2160),
      SWHD_RESOLUSI_HEMAT: toInt(env.SWHD_RESOLUSI_HEMAT, 720, 360, 1080),
      SWHD_FOTO_LEBAR_MAKS: toInt(env.SWHD_FOTO_LEBAR_MAKS, 1440, 480, 4096),
      SWHD_FOTO_TINGGI_MAKS: toInt(env.SWHD_FOTO_TINGGI_MAKS, 2560, 480, 4096),
      ENHANCE_DEFAULT: toBool(env.SWHD_ENHANCE_DEFAULT, true),
      CRF_ENHANCE: toInt(env.SWHD_CRF_ENHANCE, 22, 16, 32),
      CRF_RINGAN: toInt(env.SWHD_CRF_RINGAN, 24, 18, 34),
      TIMEOUT_FFPROBE_MS: toInt(env.TIMEOUT_FFPROBE_DTK, 25, 5, 120) * 1000,
      TIMEOUT_VIDEO_MS: toInt(env.TIMEOUT_VIDEO_DTK, 300, 30, 1800) * 1000,
      TIMEOUT_FOTO_MS: toInt(env.TIMEOUT_FOTO_DTK, 75, 10, 300) * 1000,
    },
    GUARD: {
      MIN_DISK_BEBAS_MB: toInt(env.MIN_DISK_BEBAS_MB, 250, 50, 10000),
      MIN_RAM_BEBAS_MB: toInt(env.MIN_RAM_BEBAS_MB, 120, 32, 4096),
    },
    CLEANUP: {
      TEMP_MAX_AGE_MS: toInt(env.TEMP_MAX_AGE_MENIT, 15, 2, 1440) * 60 * 1000,
      GC_INTERVAL_MS: toInt(env.GC_INTERVAL_MENIT, 10, 1, 180) * 60 * 1000,
      LOG_MAX_BYTES: toInt(env.LOG_MAX_MB, 2, 1, 50) * 1024 * 1024,
    },
    KONEKSI: {
      KEEP_ALIVE_MS: toInt(env.KEEP_ALIVE_MS, 18000, 10000, 60000),
      CONNECT_TIMEOUT_MS: toInt(env.CONNECT_TIMEOUT_MS, 45000, 15000, 120000),
    },
    TIMEOUT_SESI_MENU_MENIT: toInt(env.TIMEOUT_SESI_MENU_MENIT, 5, 1, 60),
    FOLDER_SESI: path.resolve(process.cwd(), env.FOLDER_SESI || './session'),
    FOLDER_TEMP: path.resolve(process.cwd(), env.FOLDER_TEMP || './temp'),
    FOLDER_LOGS: path.resolve(process.cwd(), env.FOLDER_LOGS || './logs'),
  };
}

module.exports = {
  parseEnvContent,
  loadDotEnv,
  loadConfig,
  isTermuxEnv,
  cleanPhone,
};
