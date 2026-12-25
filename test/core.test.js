'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parseEnvContent, loadConfig } = require('../src/config');
const {
  sapuTempKadaluarsa,
  rotasiLogJikaBesar,
  bersihkanSesiKadaluarsa,
} = require('../src/cleanup');
const {
  klasifikasiDokumen,
  hitungDimensiTarget,
  hitungUkuranWatermark,
  bangunFilterWatermarkVideo,
  bangunFilterScaleDanEnhance,
  hitungBudgetVideo,
  bangunArgumenVideo,
} = require('../src/media');
const { teksMenuUtama, teksMenuSwhd, teksMenuBantuan } = require('../src/messages');

test('parseEnvContent handles comments, quotes, and blanks', () => {
  const parsed = parseEnvContent(`
    # komentar
    NOMOR_BOT=6281234567890
    WATERMARK_TEXT="novedia"
    EMPTY=
    ADMIN_TAMPIL='0812-0000'
  `);

  assert.equal(parsed.NOMOR_BOT, '6281234567890');
  assert.equal(parsed.WATERMARK_TEXT, 'novedia');
  assert.equal(parsed.EMPTY, '');
  assert.equal(parsed.ADMIN_TAMPIL, '0812-0000');
});

test('loadConfig uses safe 2-3GB Termux defaults and strips non-digits from phones', () => {
  const cfg = loadConfig({
    NOMOR_BOT: '+62 812-3456-7890',
    ADMIN_WA: '+62 811-2222-3333',
    WATERMARK_TEXT: 'novedia',
  });

  assert.equal(cfg.NOMOR_BOT, '6281234567890');
  assert.equal(cfg.ADMIN.NOMOR_WA, '6281122223333');
  assert.equal(cfg.WATERMARK.TEKS, 'novedia');
  assert.equal(cfg.WATERMARK.OPACITY, 0.25);
  assert.equal(cfg.FFMPEG.THREADS, '1');
  assert.equal(cfg.BATAS_UKURAN_MB, 120);
  assert.ok(cfg.TARGET_VIDEO_STORY_MB <= cfg.BATAS_VIDEO_STORY_MB);
  assert.ok(cfg.BATAS_VIDEO_STORY_MB <= 64);
});

test('klasifikasiDokumen falls back to mimetype when filename lacks extension', () => {
  assert.deepEqual(klasifikasiDokumen('video_no_ext', 'video/mp4'), {
    jenis: 'video',
    ekstensi: '.mp4',
    fotoKhusus: false,
  });
  assert.deepEqual(klasifikasiDokumen('foto.heic', ''), {
    jenis: 'foto',
    ekstensi: '.heic',
    fotoKhusus: true,
  });
  assert.equal(klasifikasiDokumen('dokumen.pdf', 'application/pdf').jenis, null);
});

test('hitungDimensiTarget preserves ratio, caps short side, and outputs even numbers', () => {
  assert.deepEqual(hitungDimensiTarget(2160, 3840, 1080), { width: 1080, height: 1920 });
  assert.deepEqual(hitungDimensiTarget(1080, 1920, 720), { width: 720, height: 1280 });
  assert.deepEqual(hitungDimensiTarget(1920, 1080, 720), { width: 1280, height: 720 });
  assert.deepEqual(hitungDimensiTarget(720, 1280, 1080), { width: 720, height: 1280 });
});

test('watermark diagonal uses video duration and proportional font size', () => {
  const wm1080 = hitungUkuranWatermark(1080, 1920);
  const wm480 = hitungUkuranWatermark(480, 854);
  assert.ok(wm1080.fontSize > wm480.fontSize);

  const shortFilter = bangunFilterWatermarkVideo({
    text: 'novedia',
    fontPath: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    opacity: 0.5,
    width: 1080,
    height: 1920,
    durationSec: 15,
  });
  assert.match(shortFilter, /text='novedia'/);
  assert.match(shortFilter, /clip\(t\/15\.000,0,1\)/);
  assert.match(shortFilter, /fontsize=19/);

  const longFilter = bangunFilterWatermarkVideo({
    text: 'novedia',
    fontPath: '',
    opacity: 0.5,
    width: 720,
    height: 1280,
    durationSec: 60,
  });
  assert.match(longFilter, /1-abs\(mod\(t\/20\.000,2\)-1\)/);
  assert.match(longFilter, /fontsize=13/);
});

test('enhance filter includes bicubic/fast 4K downscale, eq, and luma-only unsharp 3x3; ringan skips enhance', () => {
  const enh = bangunFilterScaleDanEnhance({
    width: 1080,
    height: 1920,
    targetShortSide: 1080,
    enhance: true,
  });
  assert.match(enh, /flags=bicubic/);
  assert.match(enh, /eq=contrast=/);
  assert.match(enh, /unsharp=3:3:/);

  const enh4k = bangunFilterScaleDanEnhance({
    width: 2160,
    height: 3840,
    targetShortSide: 1080,
    enhance: true,
  });
  assert.match(enh4k, /flags=bilinear/);
  assert.match(enh4k, /unsharp=3:3:/);

  const ringan = bangunFilterScaleDanEnhance({
    width: 1080,
    height: 1920,
    targetShortSide: 1080,
    enhance: false,
  });
  assert.match(ringan, /flags=bilinear/);
  assert.doesNotMatch(ringan, /unsharp/);
});

test('hitungBudgetVideo keeps short videos at 1080p, steps down long ones to 720p, and rejects huge ones', () => {
  const cfg = loadConfig({});

  const short = hitungBudgetVideo({
    durationSec: 30,
    hasAudio: true,
    width: 1080,
    height: 1920,
    config: cfg,
  });
  assert.equal(short.ok, true);
  assert.equal(short.targetShortSide, 1080);

  const medium = hitungBudgetVideo({
    durationSec: 450,
    hasAudio: true,
    width: 1080,
    height: 1920,
    config: cfg,
  });
  assert.equal(medium.ok, true);
  assert.equal(medium.targetShortSide, 720);
  assert.equal(medium.pakaiResolusiHemat, true);

  const tooLong = hitungBudgetVideo({
    durationSec: 3600,
    hasAudio: true,
    width: 1080,
    height: 1920,
    config: cfg,
  });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.reason, /terlalu panjang/i);
});

test('bangunArgumenVideo outputs -an when video has no audio and uses bt709 tags', () => {
  const cfg = loadConfig({ WATERMARK_TEXT: 'novedia' });
  const meta = { width: 1080, height: 1920, durationSec: 12, hasAudio: false };
  const budget = hitungBudgetVideo({ ...meta, config: cfg });
  const { args } = bangunArgumenVideo({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    meta,
    budget,
    config: cfg,
    fontPath: '',
    enhance: true,
  });
  assert.ok(args.includes('-an'));
  assert.ok(args.includes('bt709'));
  assert.ok(args.includes('+faststart'));
});

test('cleanup helpers delete expired temp files, prune sessions, and rotate oversized logs', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nvbot-test-'));
  try {
    const tempDir = path.join(tmpRoot, 'temp');
    const logsDir = path.join(tmpRoot, 'logs');
    fs.mkdirSync(tempDir);
    fs.mkdirSync(logsDir);

    const oldFile = path.join(tempDir, 'old.tmp');
    const newFile = path.join(tempDir, 'new.tmp');
    fs.writeFileSync(oldFile, 'sampah');
    fs.writeFileSync(newFile, 'baru');
    const oldTime = (Date.now() - 3600_000) / 1000;
    fs.utimesSync(oldFile, oldTime, oldTime);

    const deleted = sapuTempKadaluarsa(tempDir, 60_000);
    assert.equal(deleted, 1);
    assert.equal(fs.existsSync(oldFile), false);
    assert.equal(fs.existsSync(newFile), true);

    const logFile = path.join(logsDir, 'nvbot.log');
    fs.writeFileSync(logFile, 'A'.repeat(20_000));
    const rotated = rotasiLogJikaBesar(logsDir, 5_000);
    assert.equal(rotated, 1);
    assert.ok(fs.statSync(logFile).size <= 5_000);

    const sesi = new Map([
      ['old@s.whatsapp.net', { tahap: 'UTAMA', terakhirAktif: Date.now() - 600_000 }],
      ['new@s.whatsapp.net', { tahap: 'UTAMA', terakhirAktif: Date.now() }],
    ]);
    assert.equal(bersihkanSesiKadaluarsa(sesi, 300_000), 1);
    assert.equal(sesi.size, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('messages hide admin section when env is empty and show watermark text', () => {
  const cfg = loadConfig({});
  assert.match(teksMenuUtama(cfg), /SWHD Jernih/);
  assert.match(teksMenuSwhd(cfg, true), /novedia/);
  assert.doesNotMatch(teksMenuBantuan(cfg), /Kontak Admin/);
});
