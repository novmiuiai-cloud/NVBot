'use strict';

function teksMenuUtama(config) {
  return [
    `*${config.NAMA_BOT}*`,
    '',
    'Balas angka untuk memilih mode:',
    '1. SWHD Jernih (Enhance HD + Auto < 64 MB)',
    '2. SWHD Ringan (Cepat & hemat HP)',
    '3. Bantuan & Info',
    '',
    'Ketik *menu* kapan saja untuk kembali ke sini.',
  ].join('\n');
}

function teksMenuSwhd(config, modeEnhance) {
  const judul = modeEnhance
    ? '*Menu 1 — SWHD Jernih (Enhance)*'
    : '*Menu 2 — SWHD Ringan (Cepat)*';

  const desc = modeEnhance
    ? '• Video & foto diperjernih (ketajaman, kontras & warna natural).'
    : '• Proses lebih cepat tanpa filter enhance tambahan.';

  return [
    judul,
    '',
    'Kirim foto atau video sebagai *Dokumen* (bukan dari galeri biasa) agar kualitas asli tetap utuh.',
    '',
    desc,
    `• Watermark diagonal otomatis (*${config.WATERMARK.TEKS}*) mengikuti durasi video.`,
    `• Batas file masuk: ${config.BATAS_UKURAN_MB} MB`,
    `• Target hasil video Story WA: ≤ ${config.TARGET_VIDEO_STORY_MB} MB (otomatis dikompres bila perlu)`,
    '• Hasil dikirim bersih tanpa caption, siap diteruskan ke Status WA.',
    '',
    'Balas *0* untuk kembali ke Menu Utama.',
  ].join('\n');
}

function teksMenuBantuan(config) {
  const lines = [
    '*Menu 3 — Bantuan*',
    '',
    '*Cara Pakai:*',
    '1. Pilih Menu *1* (SWHD Jernih) atau *2* (SWHD Ringan).',
    '2. Tekan ikon klip/lampiran → pilih *Dokumen*.',
    '3. Kirim foto atau video dari penyimpanan HP.',
    '4. Tunggu proses selesai, lalu teruskan hasilnya ke Status WA.',
    '',
    '*Tips Agar Makin Jernih:*',
    '• Pastikan kirim sebagai *Dokumen*, bukan galeri.',
    '• Video panjang otomatis disesuaikan bitrate & resolusinya agar tetap muat di bawah batas 64 MB Story WA.',
    '• Semua file sementara otomatis dihapus setelah selesai diproses.',
    '',
    '*Navigasi:*',
    '• *menu* / *start* / *mulai* : Ke Menu Utama',
    '• *0* : Kembali ke Menu Utama',
    `• Sesi otomatis reset setelah ${config.TIMEOUT_SESI_MENU_MENIT} menit.`,
  ];

  if (config.ADMIN.NOMOR_WA || config.ADMIN.NOMOR_TAMPIL) {
    lines.push('', '*Kontak Admin:*');
    if (config.ADMIN.NOMOR_TAMPIL) lines.push(config.ADMIN.NOMOR_TAMPIL);
    if (config.ADMIN.NOMOR_WA) lines.push(`https://wa.me/${config.ADMIN.NOMOR_WA}`);
  }

  lines.push('', 'Balas *0* untuk kembali ke Menu Utama.');
  return lines.join('\n');
}

module.exports = {
  teksMenuUtama,
  teksMenuSwhd,
  teksMenuBantuan,
};
