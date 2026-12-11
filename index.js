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
      if (!text) return;

      if (text === '!ping') {
        await sock.sendMessage(msg.key.remoteJid, { text: 'pong' }, { quoted: msg });
      } else if (text === '!status') {
        const uptimeSec = Math.floor(process.uptime());
        await sock.sendMessage(
          msg.key.remoteJid,
          { text: `NVBot aktif | Uptime: ${uptimeSec}s` },
          { quoted: msg }
        );
      }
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
