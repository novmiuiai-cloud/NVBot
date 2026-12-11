const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');

const RECONNECT_DELAY_MS = 5000;
let isStarting = false;

function extractMessageText(msg) {
  const m = msg?.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  ).trim();
}

function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;
  return `${hours}j ${minutes}m ${seconds}d`;
}

async function handleCommand(sock, msg, text) {
  const parts = text.split(/\s+/);
  const cmd = parts[0].toLowerCase();
  const argText = text.slice(parts[0].length).trim();
  const jid = msg.key.remoteJid;

  if (cmd === '!ping') {
    await sock.sendMessage(jid, { text: 'pong' }, { quoted: msg });
  } else if (cmd === '!status') {
    const uptime = formatDuration(process.uptime());
    const memMb = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);
    await sock.sendMessage(
      jid,
      { text: `NVBot aktif\nUptime: ${uptime}\nMemori: ${memMb} MB` },
      { quoted: msg }
    );
  } else if (cmd === '!info') {
    await sock.sendMessage(
      jid,
      { text: `NVBot v1.0.0\nNode.js: ${process.version}\nCreator: novmiui` },
      { quoted: msg }
    );
  } else if (cmd === '!echo') {
    if (!argText) {
      await sock.sendMessage(jid, { text: 'Format: !echo <teks>' }, { quoted: msg });
      return;
    }
    await sock.sendMessage(jid, { text: argText }, { quoted: msg });
  } else if (cmd === '!help') {
    await sock.sendMessage(
      jid,
      {
        text: [
          'Daftar Perintah NVBot:',
          '- !ping : cek respon bot',
          '- !status : cek uptime & memori',
          '- !info : info versi & runtime',
          '- !echo <teks> : ulangi pesan teks',
          '- !help : tampilkan menu ini'
        ].join('\n')
      },
      { quoted: msg }
    );
  }
}

async function startBot() {
  if (isStarting) return;
  isStarting = true;

  try {
    const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
    const sock = makeWASocket({
      logger: pino({ level: 'silent' }),
      auth: state,
      printQRInTerminal: true
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
      if (connection === 'close') {
        isStarting = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        console.log(`Koneksi tertutup (code: ${statusCode ?? 'unknown'}). Reconnect: ${shouldReconnect}`);
        if (shouldReconnect) {
          setTimeout(() => startBot(), RECONNECT_DELAY_MS);
        } else {
          console.log('Sesi loggedOut. Hapus folder ./auth_info untuk login ulang.');
        }
      } else if (connection === 'open') {
        isStarting = false;
        console.log('NVBot terhubung ke WhatsApp.');
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      const msg = messages?.[0];
      if (!msg?.message || msg.key?.fromMe) return;

      const text = extractMessageText(msg);
      if (!text.startsWith('!')) return;

      await handleCommand(sock, msg, text);
    });
  } catch (err) {
    isStarting = false;
    console.error('Gagal menjalankan NVBot:', err?.message || err);
    setTimeout(() => startBot(), RECONNECT_DELAY_MS);
  }
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});

startBot();
