'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { hapusFileAman } = require('./cleanup');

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

let cachedMagickCmd;

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function escapeDrawtext(teks) {
  return String(teks || '')
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%');
}

function jalankanBiner(cmd, args, opsi = {}) {
  const { timeout = 0, ...rest } = opsi;
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        maxBuffer: 10 * 1024 * 1024,
        timeout,
        killSignal: 'SIGKILL',
        ...rest,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stderr = stderr ? String(stderr) : '';
          return reject(err);
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function cariJalurFont(config) {
  const prefix = process.env.PREFIX || '/data/data/com.termux/files/usr';
  const kandidat = [
    config?.WATERMARK?.JALUR_FONT_MANUAL,
    path.resolve(process.cwd(), 'assets/font.ttf'),
    path.join(prefix, 'share/fonts/TTF/DejaVuSans-Bold.ttf'),
    path.join(prefix, 'share/fonts/TTF/DejaVuSans.ttf'),
    path.join(prefix, 'share/fonts/dejavu/DejaVuSans-Bold.ttf'),
    path.join(prefix, 'share/fonts/dejavu/DejaVuSans.ttf'),
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    '/system/fonts/Roboto-Medium.ttf',
    '/system/fonts/Roboto-Regular.ttf',
    '/system/fonts/DroidSans.ttf',
  ].filter(Boolean);

  for (const jalur of kandidat) {
    if (fs.existsSync(jalur)) return jalur;
  }
  return '';
}

async function deteksiImageMagick() {
  if (cachedMagickCmd !== undefined) return cachedMagickCmd;

  for (const cmd of ['magick', 'convert']) {
    try {
      await jalankanBiner(cmd, ['-version'], { timeout: 5000 });
      cachedMagickCmd = cmd;
      return cmd;
    } catch (_) {
      // Coba kandidat berikutnya.
    }
  }
  cachedMagickCmd = '';
  return '';
}

async function cekPrasyaratSistem(config) {
  const hasil = {
    ffmpeg: false,
    ffprobe: false,
    drawtext: false,
    magickCmd: '',
    fontPath: cariJalurFont(config),
  };

  try {
    await jalankanBiner('ffmpeg', ['-version'], { timeout: 5000 });
    hasil.ffmpeg = true;
  } catch (_) {}

  try {
    await jalankanBiner('ffprobe', ['-version'], { timeout: 5000 });
    hasil.ffprobe = true;
  } catch (_) {}

  if (hasil.ffmpeg) {
    try {
      const { stdout } = await jalankanBiner('ffmpeg', ['-hide_banner', '-filters'], {
        timeout: 5000,
      });
      hasil.drawtext = /\bdrawtext\b/.test(String(stdout));
    } catch (_) {}
  }

  hasil.magickCmd = await deteksiImageMagick();
  return hasil;
}

function klasifikasiDokumen(fileName, mimetype) {
  const ext = path.extname(fileName || '').toLowerCase();
  const mime = String(mimetype || '').toLowerCase();

  if (EKSTENSI_VIDEO.has(ext) || mime.startsWith('video/')) {
    return {
      jenis: 'video',
      ekstensi: ext || tebakEkstensiDariMime(mime, '.mp4'),
      fotoKhusus: false,
    };
  }

  if (EKSTENSI_FOTO_KHUSUS.has(ext) || /image\/(heic|heif|avif|tiff|bmp|gif|x-icon)/.test(mime)) {
    return {
      jenis: 'foto',
      ekstensi: ext || tebakEkstensiDariMime(mime, '.heic'),
      fotoKhusus: true,
    };
  }

  if (EKSTENSI_FOTO_STANDAR.has(ext) || mime.startsWith('image/')) {
    return {
      jenis: 'foto',
      ekstensi: ext || tebakEkstensiDariMime(mime, '.jpg'),
      fotoKhusus: false,
    };
  }

  return { jenis: null, ekstensi: ext, fotoKhusus: false };
}

function tebakEkstensiDariMime(mime, fallback) {
  const peta = {
    'video/mp4': '.mp4',
    'video/quicktime': '.mov',
    'video/x-matroska': '.mkv',
    'video/webm': '.webm',
    'video/3gpp': '.3gp',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/heic': '.heic',
    'image/heif': '.heif',
    'image/avif': '.avif',
    'image/tiff': '.tiff',
    'image/bmp': '.bmp',
    'image/gif': '.gif',
  };
  return peta[mime] || fallback;
}

function ambilRotasiStream(videoStream) {
  if (!videoStream) return 0;
  if (videoStream.tags && videoStream.tags.rotate) {
    const r = Number.parseInt(videoStream.tags.rotate, 10);
    if (Number.isFinite(r)) return Math.abs(r) % 360;
  }
  if (Array.isArray(videoStream.side_data_list)) {
    for (const sd of videoStream.side_data_list) {
      if (sd && sd.rotation !== undefined) {
        const r = Number.parseInt(sd.rotation, 10);
        if (Number.isFinite(r)) return Math.abs(r) % 360;
      }
    }
  }
  return 0;
}

async function probeMedia(filePath, timeoutMs = 25000) {
  const { stdout } = await jalankanBiner(
    'ffprobe',
    [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { timeout: timeoutMs }
  );

  const info = JSON.parse(String(stdout || '{}'));
  const streams = Array.isArray(info.streams) ? info.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  let width = Number(videoStream?.width || 0);
  let height = Number(videoStream?.height || 0);
  const rotasi = ambilRotasiStream(videoStream);
  if (rotasi === 90 || rotasi === 270) {
    [width, height] = [height, width];
  }

  const durasiFormat = Number(info.format?.duration || 0);
  const durasiStream = Number(videoStream?.duration || 0);
  const durationSec = Number.isFinite(durasiFormat) && durasiFormat > 0
    ? durasiFormat
    : (Number.isFinite(durasiStream) && durasiStream > 0 ? durasiStream : 0);

  return {
    width,
    height,
    durationSec,
    hasAudio: Boolean(audioStream),
    hasVideo: Boolean(videoStream),
    codec: videoStream?.codec_name || '',
    bitRate: Number(info.format?.bit_rate || 0),
    rotasi,
  };
}

function hitungDimensiTarget(width, height, maxShortSide) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) {
    return { width: maxShortSide, height: maxShortSide };
  }

  const shortSide = Math.min(w, h);
  const skala = shortSide > maxShortSide ? maxShortSide / shortSide : 1;

  const outW = Math.max(2, Math.floor((w * skala) / 2) * 2);
  const outH = Math.max(2, Math.floor((h * skala) / 2) * 2);
  return { width: outW, height: outH };
}

function hitungUkuranWatermark(width, height) {
  const sisiPendek = Math.max(240, Math.min(width || 720, height || 720));
  const fontSize = clamp(Math.round(sisiPendek * 0.018), 10, 22);
  const margin = clamp(Math.round(sisiPendek * 0.022), 10, 28);
  return { fontSize, margin };
}

/**
 * Watermark diagonal video yang benar-benar proporsional terhadap durasi & resolusi:
 * - Durasi <= 30 dtk: 1 lintasan diagonal mulus dari pojok kiri-atas ke kanan-bawah.
 * - Durasi > 30 dtk: bolak-balik diagonal halus (target ~20 dtk per lintasan) yang pas dengan durasi.
 */
function bangunFilterWatermarkVideo({ text, fontPath, opacity, width, height, durationSec }) {
  const { fontSize, margin } = hitungUkuranWatermark(width, height);
  const wmTeks = escapeDrawtext(text || 'novedia');
  const opsiFont = fontPath ? `fontfile='${escapeDrawtext(fontPath)}':` : '';
  const alpha = clamp(Number(opacity) || 0.25, 0.05, 1.0).toFixed(2);
  const shadowAlpha = clamp((Number(opacity) || 0.25) * 0.6, 0.08, 0.65).toFixed(2);

  const durasiAman = Number.isFinite(durationSec) && durationSec > 0.5 ? durationSec : 15;
  let progresExpr;

  if (durasiAman <= 30) {
    progresExpr = `clip(t/${durasiAman.toFixed(3)},0,1)`;
  } else {
    const jumlahLintasan = Math.max(2, Math.round(durasiAman / 20));
    const periode = durasiAman / jumlahLintasan;
    progresExpr = `1-abs(mod(t/${periode.toFixed(3)},2)-1)`;
  }

  const maxX = `max(0,w-tw-${margin * 2})`;
  const maxY = `max(0,h-th-${margin * 2})`;

  return (
    `drawtext=${opsiFont}text='${wmTeks}':fontsize=${fontSize}:` +
    `fontcolor=white@${alpha}:shadowcolor=black@${shadowAlpha}:shadowx=1:shadowy=1:` +
    `x='${margin}+${maxX}*${progresExpr}':` +
    `y='${margin}+${maxY}*${progresExpr}'`
  );
}

/**
 * Filter enhance video yang jernih ala TikTok dan tetap cepat di VPS 1 vCPU (termasuk sumber 4K).
 * Tidak memakai denoiser temporal berat (nlmeans/hqdn3d tinggi) agar proses tidak timeout.
 */
function bangunFilterScaleDanEnhance({ width, height, targetShortSide, enhance }) {
  const inputShort = Math.min(Number(width) || 0, Number(height) || 0);
  const isOversized4k = inputShort > targetShortSide * 1.5;
  const scaleFlags = enhance && !isOversized4k ? 'bicubic' : 'bilinear';
  const scaleFilter =
    `scale='if(lte(min(iw,ih),${targetShortSide}),trunc(iw/2)*2,` +
    `if(lt(iw,ih),${targetShortSide},trunc(iw*${targetShortSide}/ih/2)*2))':` +
    `'if(lte(min(iw,ih),${targetShortSide}),trunc(ih/2)*2,` +
    `if(lt(iw,ih),trunc(ih*${targetShortSide}/iw/2)*2,${targetShortSide}))':flags=${scaleFlags}`;

  if (!enhance) return scaleFilter;

  const target = hitungDimensiTarget(width, height, targetShortSide);
  const sharpAmount = Math.min(target.width, target.height) < 720 ? '0.55' : '0.68';

  return (
    `${scaleFilter},` +
    `eq=contrast=1.05:saturation=1.10:brightness=0.01:gamma=1.02,` +
    `unsharp=3:3:${sharpAmount}:3:3:0.0`
  );
}

/**
 * Hitung budget bitrate agar hasil video tetap di bawah batas 64 MB Story WA.
 */
function hitungBudgetVideo({ durationSec, hasAudio, width, height, config, forceLowRes = false }) {
  const durasi = Number(durationSec) || 0;
  if (durasi <= 0) {
    return {
      ok: false,
      reason: 'Durasi video tidak terbaca. Pastikan file tidak rusak.',
    };
  }

  const targetBytes = config.TARGET_VIDEO_STORY_MB * 1024 * 1024;
  // Margin 10% agar puncak VBV & overhead kontainer MP4 tidak tembus 64 MB.
  const safetyFactor = 0.9;
  const totalKbps = Math.floor(((targetBytes * 8 * safetyFactor) / 1000) / durasi);

  const audioKbps = hasAudio
    ? (totalKbps < 850 ? 64 : totalKbps < 1600 ? 96 : 128)
    : 0;
  const maxVideoKbps = totalKbps - audioKbps;

  if (maxVideoKbps < 200) {
    const maksMenit = Math.floor((targetBytes * 8 * safetyFactor) / 1000 / 264 / 60);
    return {
      ok: false,
      reason: `Video terlalu panjang (${Math.ceil(durasi / 60)} menit) untuk masuk batas ${config.BATAS_VIDEO_STORY_MB} MB Story WA. Potong jadi sekitar ≤ ${Math.max(5, maksMenit)} menit lalu kirim ulang.`,
    };
  }

  const shortSideInput = width > 0 && height > 0 ? Math.min(width, height) : config.FFMPEG.SWHD_RESOLUSI_MAKS;
  const pakaiResolusiHemat = forceLowRes || maxVideoKbps < 1100;
  const targetShortSide = pakaiResolusiHemat
    ? Math.min(shortSideInput, config.FFMPEG.SWHD_RESOLUSI_HEMAT)
    : Math.min(shortSideInput, config.FFMPEG.SWHD_RESOLUSI_MAKS);

  const avgBitrateKbps = Math.max(180, Math.floor(maxVideoKbps * 0.88));
  const bufsizeKbps = Math.max(400, maxVideoKbps * 2);

  return {
    ok: true,
    targetShortSide: Math.max(240, targetShortSide),
    audioKbps,
    maxVideoKbps,
    avgBitrateKbps,
    bufsizeKbps,
    pakaiResolusiHemat,
  };
}

function bangunArgumenVideo({
  inputPath,
  outputPath,
  meta,
  budget,
  config,
  fontPath,
  enhance,
  modeAbr = false,
}) {
  const targetDim = hitungDimensiTarget(meta.width, meta.height, budget.targetShortSide);
  const filterMedia = bangunFilterScaleDanEnhance({
    width: meta.width,
    height: meta.height,
    targetShortSide: budget.targetShortSide,
    enhance,
  });
  const filterWatermark = bangunFilterWatermarkVideo({
    text: config.WATERMARK.TEKS,
    fontPath,
    opacity: config.WATERMARK.OPACITY,
    width: targetDim.width,
    height: targetDim.height,
    durationSec: meta.durationSec,
  });

  const args = [
    '-y',
    '-v', 'error',
    '-threads', config.FFMPEG.THREADS,
    '-i', inputPath,
    '-map_metadata', '-1',
    '-vf', `${filterMedia},${filterWatermark}`,
    '-c:v', 'libx264',
    '-preset', config.FFMPEG.PRESET,
    '-profile:v', 'high',
    '-level', '4.1',
    '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709',
    '-color_trc', 'bt709',
    '-colorspace', 'bt709',
  ];

  if (modeAbr) {
    args.push(
      '-b:v', `${budget.avgBitrateKbps}k`,
      '-maxrate', `${budget.maxVideoKbps}k`,
      '-bufsize', `${budget.bufsizeKbps}k`
    );
  } else {
    const crf = enhance ? config.FFMPEG.CRF_ENHANCE : config.FFMPEG.CRF_RINGAN;
    args.push(
      '-crf', String(crf),
      '-maxrate', `${budget.maxVideoKbps}k`,
      '-bufsize', `${budget.bufsizeKbps}k`
    );
  }

  if (meta.hasAudio && budget.audioKbps > 0) {
    args.push('-c:a', 'aac', '-b:a', `${budget.audioKbps}k`, '-ar', '48000', '-ac', '2');
  } else {
    args.push('-an');
  }

  args.push('-movflags', '+faststart', outputPath);
  return { args, targetDim };
}

async function prosesSwhdVideo({ inputPath, outputPath, config, enhance, daftarTemp }) {
  const meta = await probeMedia(inputPath, config.FFMPEG.TIMEOUT_FFPROBE_MS);
  if (!meta.hasVideo) {
    throw new Error('NO_VIDEO_STREAM');
  }

  const budgetAwal = hitungBudgetVideo({
    durationSec: meta.durationSec,
    hasAudio: meta.hasAudio,
    width: meta.width,
    height: meta.height,
    config,
    forceLowRes: false,
  });

  if (!budgetAwal.ok) {
    const err = new Error(budgetAwal.reason);
    err.userMessage = budgetAwal.reason;
    throw err;
  }

  const fontPath = cariJalurFont(config);
  const { args } = bangunArgumenVideo({
    inputPath,
    outputPath,
    meta,
    budget: budgetAwal,
    config,
    fontPath,
    enhance,
    modeAbr: false,
  });

  await jalankanBiner('ffmpeg', args, { timeout: config.FFMPEG.TIMEOUT_VIDEO_MS });

  const batasStoryByte = config.BATAS_VIDEO_STORY_MB * 1024 * 1024;
  let ukuranHasil = fs.statSync(outputPath).size;
  let dikompresUlang = false;

  // Jaring pengaman: bila hasil masih melewati batas 64 MB Story WA, lakukan 1 pass ABR ketat.
  if (ukuranHasil > batasStoryByte) {
    dikompresUlang = true;
    const budgetKetat = hitungBudgetVideo({
      durationSec: meta.durationSec,
      hasAudio: meta.hasAudio,
      width: meta.width,
      height: meta.height,
      config: {
        ...config,
        TARGET_VIDEO_STORY_MB: Math.max(8, config.TARGET_VIDEO_STORY_MB - 6),
      },
      forceLowRes: true,
    });

    if (!budgetKetat.ok) {
      const err = new Error(budgetKetat.reason);
      err.userMessage = budgetKetat.reason;
      throw err;
    }

    const retryPath = outputPath.replace(/\.mp4$/i, '_cmp.mp4');
    daftarTemp.push(retryPath);

    const retry = bangunArgumenVideo({
      inputPath,
      outputPath: retryPath,
      meta,
      budget: budgetKetat,
      config,
      fontPath,
      enhance: false,
      modeAbr: true,
    });

    await jalankanBiner('ffmpeg', retry.args, { timeout: config.FFMPEG.TIMEOUT_VIDEO_MS });
    hapusFileAman([outputPath]);
    fs.renameSync(retryPath, outputPath);
    ukuranHasil = fs.statSync(outputPath).size;
  }

  return {
    meta,
    ukuranHasil,
    targetShortSide: budgetAwal.targetShortSide,
    dikompresUlang,
  };
}

async function pilihPosisiWatermarkFoto(jalurFoto, margin, config) {
  const targetLuma = 210;
  const baseAlpha = clamp(Number(config?.WATERMARK?.OPACITY) || 0.25, 0.05, 1.0);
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

  const fallback = {
    x: `w-tw-${margin}`,
    y: `h-th-${margin}`,
    fontColor: 'white',
    shadowColor: 'black',
    alpha: Number(baseAlpha.toFixed(2)),
    shadowAlpha: Number(clamp(baseAlpha * 0.6, 0.08, 0.65).toFixed(2)),
  };

  try {
    const { stdout } = await jalankanBiner(
      'ffmpeg',
      [
        '-v', 'error',
        '-threads', config.FFMPEG.THREADS,
        '-i', jalurFoto,
        '-frames:v', '1',
        '-vf', 'scale=3:3:flags=area,format=gray',
        '-f', 'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', timeout: 15000 }
    );

    if (!Buffer.isBuffer(stdout) || stdout.length < 9) {
      return fallback;
    }

    let indeksTerbaik = 8;
    let skorTerbaik = Infinity;
    let lumaTerbaik = 180;

    for (let i = 0; i < 9; i++) {
      const luma = stdout[i];
      let skor = Math.abs(luma - targetLuma);
      if (koordinatGrid[i].tengah) skor += 40;
      if (luma >= 252) skor += 20;

      if (skor < skorTerbaik) {
        skorTerbaik = skor;
        indeksTerbaik = i;
        lumaTerbaik = luma;
      }
    }

    // Kontras adaptif: jika area sangat putih, gunakan teks gelap halus agar tetap terbaca.
    const areaTerang = lumaTerbaik >= 232;
    const rawAlpha = areaTerang
      ? baseAlpha * 0.72
      : (lumaTerbaik <= 70 ? baseAlpha * 0.9 : baseAlpha);
    const alpha = clamp(rawAlpha, 0.05, 1.0);
    return {
      x: koordinatGrid[indeksTerbaik].x,
      y: koordinatGrid[indeksTerbaik].y,
      fontColor: areaTerang ? 'black' : 'white',
      shadowColor: areaTerang ? 'white' : 'black',
      alpha: Number(alpha.toFixed(2)),
      shadowAlpha: Number(clamp(alpha * 0.6, 0.08, 0.65).toFixed(2)),
    };
  } catch (err) {
    console.error('[WM-GRID]', err.message);
    return fallback;
  }
}

async function konversiFotoViaMagick(inputPath, hasilPngPath, config) {
  const cmd = await deteksiImageMagick();
  if (!cmd) {
    const err = new Error('IMAGEMAGICK_MISSING');
    err.userMessage = 'Format foto khusus ini membutuhkan ImageMagick yang belum terpasang di server/Termux.';
    throw err;
  }

  await jalankanBiner(
    cmd,
    [`${inputPath}[0]`, '-auto-orient', '-strip', hasilPngPath],
    { timeout: config.FFMPEG.TIMEOUT_FOTO_MS }
  );
}

async function prosesFotoViaFfmpeg(sumberPath, outputPath, config, enhance) {
  let width = 1080;
  let height = 1080;
  try {
    const meta = await probeMedia(sumberPath, config.FFMPEG.TIMEOUT_FFPROBE_MS);
    if (meta.width > 0 && meta.height > 0) {
      width = meta.width;
      height = meta.height;
    }
  } catch (_) {}

  const maxW = config.FFMPEG.SWHD_FOTO_LEBAR_MAKS;
  const maxH = config.FFMPEG.SWHD_FOTO_TINGGI_MAKS;
  const skalaFoto = Math.min(1, maxW / width, maxH / height);
  const outW = Math.max(2, Math.round(width * skalaFoto));
  const outH = Math.max(2, Math.round(height * skalaFoto));

  const { fontSize, margin } = hitungUkuranWatermark(outW, outH);
  const posisi = await pilihPosisiWatermarkFoto(sumberPath, margin, config);
  const fontPath = cariJalurFont(config);
  const opsiFont = fontPath ? `fontfile='${escapeDrawtext(fontPath)}':` : '';
  const wmTeks = escapeDrawtext(config.WATERMARK.TEKS);

  const filterScale = `scale='min(${maxW},iw)':'min(${maxH},ih)':force_original_aspect_ratio=decrease:flags=${enhance ? 'bicubic' : 'bilinear'}`;
  const filterEnhance = enhance
    ? `,eq=contrast=1.04:saturation=1.07:brightness=0.01,unsharp=3:3:0.55:3:3:0.0`
    : '';
  const filterWatermark =
    `drawtext=${opsiFont}text='${wmTeks}':fontsize=${fontSize}:` +
    `fontcolor=${posisi.fontColor}@${posisi.alpha}:` +
    `shadowcolor=${posisi.shadowColor}@${posisi.shadowAlpha}:shadowx=1:shadowy=1:` +
    `x='${posisi.x}':y='${posisi.y}'`;

  const vf = `${filterScale}${filterEnhance},${filterWatermark}`;

  await jalankanBiner(
    'ffmpeg',
    [
      '-y',
      '-v', 'error',
      '-threads', config.FFMPEG.THREADS,
      '-i', sumberPath,
      '-frames:v', '1',
      '-map_metadata', '-1',
      '-vf', vf,
      '-q:v', '2',
      outputPath,
    ],
    { timeout: config.FFMPEG.TIMEOUT_FOTO_MS }
  );
}

async function prosesSwhdFoto({ inputPath, fotoKhusus, outputPath, config, enhance, daftarTemp }) {
  if (fotoKhusus) {
    const tempPng = outputPath.replace(/\.jpg$/i, '_mgk.png');
    daftarTemp.push(tempPng);
    await konversiFotoViaMagick(inputPath, tempPng, config);
    await prosesFotoViaFfmpeg(tempPng, outputPath, config, enhance);
    return;
  }

  try {
    await prosesFotoViaFfmpeg(inputPath, outputPath, config, enhance);
  } catch (errFfmpeg) {
    console.error('[FOTO-FALLBACK-MAGICK]', errFfmpeg.message);
    const tempPng = outputPath.replace(/\.jpg$/i, '_fb.png');
    daftarTemp.push(tempPng);
    await konversiFotoViaMagick(inputPath, tempPng, config);
    await prosesFotoViaFfmpeg(tempPng, outputPath, config, enhance);
  }
}

module.exports = {
  jalankanBiner,
  cariJalurFont,
  deteksiImageMagick,
  cekPrasyaratSistem,
  klasifikasiDokumen,
  probeMedia,
  hitungDimensiTarget,
  hitungUkuranWatermark,
  bangunFilterWatermarkVideo,
  bangunFilterScaleDanEnhance,
  hitungBudgetVideo,
  bangunArgumenVideo,
  prosesSwhdVideo,
  prosesSwhdFoto,
  escapeDrawtext,
};
