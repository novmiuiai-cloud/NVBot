'use strict';

const fs = require('fs');
const path = require('path');

function pastikanFolder(jalurFolder) {
  if (!fs.existsSync(jalurFolder)) {
    fs.mkdirSync(jalurFolder, { recursive: true });
  }
}

function hapusFileAman(daftarFile) {
  for (const file of daftarFile) {
    if (!file) continue;
    try {
      if (fs.existsSync(file)) {
        fs.rmSync(file, { recursive: true, force: true });
      }
    } catch (err) {
      console.error('[CLEANUP]', err.message);
    }
  }
}

/**
 * Hapus seluruh isi folder temp saat boot / shutdown.
 * Tidak pernah menyentuh folder session!
 */
function bersihkanFolderTempTotal(folderTemp) {
  pastikanFolder(folderTemp);
  let terhapus = 0;
  try {
    for (const nama of fs.readdirSync(folderTemp)) {
      const target = path.join(folderTemp, nama);
      fs.rmSync(target, { recursive: true, force: true });
      terhapus += 1;
    }
  } catch (err) {
    console.error('[CLEANUP-TEMP]', err.message);
  }
  return terhapus;
}

/**
 * Hapus berkas sampah di ./temp yang lebih tua dari maxAgeMs.
 * Aman dipanggil berkala selama bot hidup.
 */
function sapuTempKadaluarsa(folderTemp, maxAgeMs, nowMs = Date.now()) {
  if (!fs.existsSync(folderTemp)) return 0;
  let terhapus = 0;

  try {
    for (const nama of fs.readdirSync(folderTemp)) {
      const target = path.join(folderTemp, nama);
      try {
        const stat = fs.statSync(target);
        if (nowMs - stat.mtimeMs >= maxAgeMs) {
          fs.rmSync(target, { recursive: true, force: true });
          terhapus += 1;
        }
      } catch (_) {
        // Berkas mungkin baru saja dihapus oleh job lain.
      }
    }
  } catch (err) {
    console.error('[GC-TEMP]', err.message);
  }

  return terhapus;
}

/**
 * Pangkas log bila ukurannya melewati batas (menjaga memori internal HP).
 */
function rotasiLogJikaBesar(folderLogs, maxBytes) {
  if (!fs.existsSync(folderLogs)) return 0;
  let dipangkas = 0;

  try {
    for (const nama of fs.readdirSync(folderLogs)) {
      if (!nama.endsWith('.log')) continue;
      const target = path.join(folderLogs, nama);
      try {
        const stat = fs.statSync(target);
        if (stat.size <= maxBytes) continue;

        // Simpan ~20% ekor terbaru agar diagnosa crash terakhir tidak hilang.
        const keepBytes = Math.min(stat.size, Math.floor(maxBytes * 0.2));
        const fd = fs.openSync(target, 'r');
        const buf = Buffer.alloc(keepBytes);
        fs.readSync(fd, buf, 0, keepBytes, stat.size - keepBytes);
        fs.closeSync(fd);
        fs.writeFileSync(target, buf);
        dipangkas += 1;
      } catch (err) {
        console.error('[GC-LOG]', err.message);
      }
    }
  } catch (err) {
    console.error('[GC-LOG-DIR]', err.message);
  }

  return dipangkas;
}

function bersihkanSesiKadaluarsa(sesiMap, timeoutMs, nowMs = Date.now()) {
  let terhapus = 0;
  for (const [jid, data] of sesiMap.entries()) {
    if (!data || nowMs - data.terakhirAktif > timeoutMs) {
      sesiMap.delete(jid);
      terhapus += 1;
    }
  }
  return terhapus;
}

function ambilDiskBebasMB(targetPath) {
  try {
    pastikanFolder(targetPath);
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(targetPath);
      const freeBytes = Number(st.bavail) * Number(st.bsize);
      if (Number.isFinite(freeBytes)) {
        return Math.floor(freeBytes / (1024 * 1024));
      }
    }
  } catch (_) {
    // Abaikan jika filesystem tidak mendukung statfs.
  }
  return null;
}

function ambilRamBebasMB() {
  try {
    if (fs.existsSync('/proc/meminfo')) {
      const content = fs.readFileSync('/proc/meminfo', 'utf8');
      const match = content.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (match) {
        return Math.floor(Number(match[1]) / 1024);
      }
    }
  } catch (_) {
    // Fallback di bawah.
  }
  return null;
}

function buatJadwalGC({ config, sesiMap, sedangSibuk }) {
  const interval = setInterval(() => {
    const sesiDihapus = bersihkanSesiKadaluarsa(
      sesiMap,
      config.TIMEOUT_SESI_MENU_MENIT * 60 * 1000
    );
    const tempDihapus = sedangSibuk()
      ? 0
      : sapuTempKadaluarsa(config.FOLDER_TEMP, config.CLEANUP.TEMP_MAX_AGE_MS);
    const logDipangkas = rotasiLogJikaBesar(
      config.FOLDER_LOGS,
      config.CLEANUP.LOG_MAX_BYTES
    );

    if (tempDihapus > 0 || logDipangkas > 0 || sesiDihapus > 20) {
      console.log(
        `[GC] temp=${tempDihapus} log=${logDipangkas} sesi=${sesiDihapus}`
      );
    }
  }, config.CLEANUP.GC_INTERVAL_MS);

  if (typeof interval.unref === 'function') interval.unref();
  return interval;
}

module.exports = {
  pastikanFolder,
  hapusFileAman,
  bersihkanFolderTempTotal,
  sapuTempKadaluarsa,
  rotasiLogJikaBesar,
  bersihkanSesiKadaluarsa,
  ambilDiskBebasMB,
  ambilRamBebasMB,
  buatJadwalGC,
};
