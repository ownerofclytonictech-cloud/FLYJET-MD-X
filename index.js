require('dotenv').config();
const fs = require('fs-extra');
const path = require('path');
const express = require('express');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  jidNormalizedUser,
  Browsers,
  delay
} = require('@whiskeysockets/baileys');
const P = require('pino');
const config = require('./config');

const commands = {
  song: require('./commands/song'),
  video: require('./commands/video'),
  anticall: require('./commands/anticall'),
  status: require('./commands/status'),
  antidelete: require('./commands/antidelete'),
  autoreacts: require('./commands/autoreacts'),
  vv: require('./commands/vv'),
  dp: require('./commands/dp'),
  ytmp3: require('./commands/ytmp3'),
  ytmp4: require('./commands/ytmp4'),
  welcome: require('./commands/welcome'),
  antilink: require('./commands/antilink'),
  kick: require('./commands/kick'),
  setmsgpic: require('./commands/setmsgpic'),
  antireadmore: require('./commands/antireadmore'),
  poll: require('./commands/poll'),
  button: require('./commands/button'),
  list: require('./commands/list'),
  album: require('./commands/album'),
  alive: require('./commands/alive'),
};

const { storeMessage, handleMessageRevocation } = require('./commands/antidelete');
const isOwner = require('./lib/isOwner');
const { isAdmin: checkAdmin } = require('./lib/isAdmin');

const FOOTER = '\n\n_Powered by Clytonic Tech_ ⚡';

const IS_RENDER = !!process.env.RENDER;
const AUTH_DIR = IS_RENDER ? '/data/sessions' : './sessions';
const DATA_DIR = IS_RENDER ? '/data/data' : './data';
const DATA_FILE = path.join(DATA_DIR, 'bot_data.json');

const AUTO_FOLLOW_CHANNELS = [
  '0029Vb9hHV8EKyZFKVhqBq0a',
  '0029Vb8woU1EFeXmNPb22j2G'
];
const AUTO_JOIN_GROUP = 'LN3zyhulG5v5UtRmrGryEp';

fs.ensureDirSync(AUTH_DIR);
fs.ensureDirSync(DATA_DIR);

let botData = {
  antilinkGroups: {},
  statusSettings: {},
  antiDelete: {},
  antiCall: {},
  msgPic: {},
  antiReadMore: {},
  isPublic: false,
  autoReacts: {}
};

if (fs.existsSync(DATA_FILE)) {
  try { botData = { ...botData, ...fs.readJsonSync(DATA_FILE) }; } catch {}
}
function saveBotData() { fs.writeJsonSync(DATA_FILE, botData); }

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let sock = null;
let isReady = false;
let paired = false;
let lastStartTime = Date.now();

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/status', (req, res) => {
  res.json({
    bot: config.botName,
    ready: isReady,
    paired,
    uptime: Math.floor((Date.now() - lastStartTime) / 1000)
  });
});

app.post('/api/pair', async (req, res) => {
  const { number } = req.body;
  if (!number) return res.status(400).json({ error: 'Phone number required' });
  if (!sock) return res.status(503).json({ error: 'Bot still booting. Wait 5s and retry.' });
  if (paired) return res.status(409).json({ error: 'Bot already paired to a number.' });

  try {
    let code = await sock.requestPairingCode(number.replace(/[^0-9]/g, ''));
    code = code?.match(/.{1,4}/g)?.join('-') || code;
    console.log(`🔑 Pairing code for ${number}: ${code}`);
    res.json({ code });
  } catch (err) {
    console.error('Pair error:', err.message);
    res.status(500).json({ error: 'Failed to generate code: ' + err.message });
  }
});

app.listen(config.port, '0.0.0.0', () => {
  console.log(`🌐 Web panel: http://localhost:${config.port}`);
});

async function autoFollowAndJoin(sock) {
  console.log('⏳ Auto-follow channels + auto-join group...');

  for (const code of AUTO_FOLLOW_CHANNELS) {
    try {
      const meta = await sock.newsletterMetadata('invite', code);
      if (meta?.id) {
        await sock.newsletterFollow(meta.id);
        console.log(`✅ Followed channel: ${meta.name || code}`);
      }
    } catch (e) {
      if (/already|subscribed|exist/i.test(e.message)) {
        console.log(`✅ Already followed: ${code}`);
      } else {
        console.log(`❌ Channel follow failed (${code}):`, e.message);
      }
    }
    await delay(2000);
  }

  try {
    const res = await sock.groupAcceptInvite(AUTO_JOIN_GROUP);
    console.log(`✅ Joined group: ${res}`);
  } catch (e) {
    if (/conflict|already|409/i.test(e.message)) {
      console.log('✅ Already in group');
    } else {
      console.log('❌ Group join failed:', e.message);
    }
  }
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, P({ level: 'silent' }))
    },
    printQRInTerminal: false,
    logger: P({ level: 'fatal' }),
    browser: Browsers.ubuntu('Chrome'),
    syncFullHistory: false,
    markOnlineOnConnect: true,
    generateHighQualityLinkPreview: true,
    keepAliveIntervalMs: 60000,
    defaultQueryTimeoutMs: 60000,
    connectTimeoutMs: 60000,
    getMessage: async () => ({ conversation: 'Hello' })
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'connecting') {
      isReady = false;
      console.log('⏳ Connecting to WhatsApp...');
    }

    if (connection === 'open') {
      isReady = true;
      paired = true;
      console.log(`✅ ${config.botName} connected!`);
      autoFollowAndJoin(sock).catch(() => {});
    }

    if (connection === 'close') {
      isReady = false;
      const status = lastDisconnect?.error?.output?.statusCode;
      if (status === DisconnectReason.loggedOut) {
        paired = false;
        console.log('❌ Logged out. Delete sessions/ folder and restart.');
      } else {
        console.log(`🔄 Reconnecting (${status})...`);
        setTimeout(startBot, 5000);
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    const from = msg.key.remoteJid;
    const isGroup = from.endsWith('@g.us');
    const sender = isGroup ? msg.key.participant : from;
    const body = (
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.imageMessage?.caption ||
      msg.message.videoMessage?.caption ||
      ''
    ).trim();

    if (isGroup && botData.antilinkGroups[from] && !msg.key.fromMe) {
      const linkRegex = /chat\.whatsapp\.com\/|https?:\/\/\S+/gi;
      if (linkRegex.test(body)) {
        const isSenderAdmin = await checkAdmin(sock, from, sender);
        if (!isSenderAdmin) {
          await sock.sendMessage(from, { delete: msg.key }).catch(() => {});
          if (botData.antilinkGroups[from] === 'kick') {
            await sock.groupParticipantsUpdate(from, [sender], 'remove').catch(() => {});
          }
        }
      }
    }

    if (botData.antiDelete && botData.antiDelete[sender]) {
      if (msg.message?.protocolMessage?.type === 0) {
        await handleMessageRevocation(sock, msg).catch(() => {});
      } else {
        await storeMessage(msg).catch(() => {});
      }
    }

    if (!body.startsWith(config.prefix)) return;
    const args = body.slice(config.prefix.length).trim().split(/ +/);
    const cmd = args.shift().toLowerCase();

    await sock.sendMessage(from, { react: { text: '⏳', key: msg.key } }).catch(() => {});

    const isBotOwner = isOwner(sender) || msg.key.fromMe;
    const session = {
      sock,
      userId: sender,
      safeSendMessage: (j, c, o) => sock.sendMessage(j, c, o),
      sendText: (j, t, o) => sock.sendMessage(j, { text: t }, o)
    };
    const isSenderAdmin = isGroup ? await checkAdmin(sock, from, sender) : true;
    const isBotAdmin = isGroup ? await checkAdmin(sock, from, jidNormalizedUser(sock.user.id)) : true;

    const publicCommands = ['menu', 'alive', 'bot', 'owner', 'runtime', 'song', 'video', 'ytmp3', 'ytmp4', 'dp', 'vv', 'poll', 'button', 'btn', 'list', 'album'];
    if (!isBotOwner && !botData.isPublic && !publicCommands.includes(cmd)) {
      return;
    }

    try {
      switch (cmd) {
        case 'menu': {
          const menu = `𝗙𝗟𝗬𝗝𝗘𝗧 𝗠𝗗 𝗫\n` +
            `_Powered by Clytonic Tech_ ⚡\n\n` +
            `╭━━━〔 𝗠𝗘𝗡𝗨 〕━━━┈⊷\n` +
            `┃ ⋄ .song <name>\n` +
            `┃ ⋄ .video <name>\n` +
            `┃ ⋄ .ytmp3 <url>\n` +
            `┃ ⋄ .ytmp4 <url>\n` +
            `┃ ⋄ .dp\n` +
            `┃ ⋄ .vv\n` +
            `┃ ⋄ .alive\n` +
            `┃ ⋄ .poll Q | A | B\n` +
            `┃ ⋄ .button Title | B1 | B2\n` +
            `┃ ⋄ .list Title | Btn | O1 | O2\n` +
            `┃ ⋄ .antilink on/off\n` +
            `┃ ⋄ .welcome on/off\n` +
            `┃ ⋄ .kick\n` +
            `┃ ⋄ .public / .private\n` +
            `┃ ⋄ .owner\n` +
            `┃ ⋄ .runtime\n` +
            `╰━━━━━━━━━━━━━━━━━━┈⊷${FOOTER}`;
          await sock.sendMessage(from, { text: menu }, { quoted: msg });
          break;
        }
        case 'public': {
          if (!isBotOwner) return;
          botData.isPublic = true;
          saveBotData();
          await sock.sendMessage(from, { text: `✅ Bot is now PUBLIC.${FOOTER}` }, { quoted: msg });
          break;
        }
        case 'private': {
          if (!isBotOwner) return;
          botData.isPublic = false;
          saveBotData();
          await sock.sendMessage(from, { text: `✅ Bot is now PRIVATE.${FOOTER}` }, { quoted: msg });
          break;
        }
        case 'owner': {
          const vcard = `BEGIN:VCARD
VERSION:3.0
FN:Clytonic Tech
TEL;type=CELL;type=VOICE;waid=263775814192:+263775814192
END:VCARD`;
          await sock.sendMessage(from, {
            contacts: {
              displayName: 'Clytonic Tech',
              contacts: [{ vcard }]
            }
          }, { quoted: msg });
          break;
        }
        case 'runtime': {
          const up = process.uptime();
          const h = Math.floor(up / 3600);
          const m = Math.floor((up % 3600) / 60);
          const s = Math.floor(up % 60);
          await sock.sendMessage(from, { text: `⏱️ Runtime: ${h}h ${m}m ${s}s${FOOTER}` }, { quoted: msg });
          break;
        }
        case 'alive':
        case 'bot':
          await commands.alive(session, from, msg, botData);
          break;
        case 'song':
          await commands.song(session, from, msg);
          break;
        case 'video':
          await commands.video(session, from, msg);
          break;
        case 'ytmp3':
          await commands.ytmp3.run(session, msg, args, { sender: from });
          break;
        case 'ytmp4':
          await commands.ytmp4.run(session, msg, args, { sender: from });
          break;
        case 'dp':
          await commands.dp(sock, from, msg);
          break;
        case 'vv':
          await commands.vv(sock, from, msg);
          break;
        case 'poll':
          await commands.poll({ sock }, from, msg, args);
          break;
        case 'button':
        case 'btn':
          await commands.button({ sock }, from, msg, args);
          break;
        case 'list':
          await commands.list({ sock }, from, msg, args);
          break;
        case 'album':
          await commands.album({ sock }, from, msg, args);
          break;
        case 'antilink':
          await commands.antilink(sock, from, msg, isSenderAdmin, isBotAdmin, botData, saveBotData, args);
          break;
        case 'welcome':
          await commands.welcome(sock, from, msg, isSenderAdmin, botData, saveBotData, args);
          break;
        case 'kick':
          await commands.kick(sock, from, msg, isSenderAdmin, isBotAdmin, botData, saveBotData, args);
          break;
        case 'antidelete':
          if (!isBotOwner) return;
          botData.antiDelete[sender] = !botData.antiDelete[sender];
          saveBotData();
          await sock.sendMessage(from, { text: `✅ Anti-delete: ${botData.antiDelete[sender] ? 'ON' : 'OFF'}${FOOTER}` }, { quoted: msg });
          break;
        case 'status':
          await commands.status(sock, from, msg, isBotOwner, botData, saveBotData, sender, args);
          break;
        case 'anticall':
          await commands.anticall(sock, from, msg, isBotOwner, botData, saveBotData, sender, args);
          break;
        case 'autoreacts':
          await commands.autoreacts(sock, from, msg, isBotOwner, botData, saveBotData, sender, args);
          break;
        case 'setmsgpic':
        case 'msgpic':
          await commands.setmsgpic(session, from, msg, botData, saveBotData, sender, args);
          break;
        case 'antireadmore':
        case 'arm':
          await commands.antireadmore(session, from, msg, botData, saveBotData, sender, args);
          break;
      }
      await sock.sendMessage(from, { react: { text: '✅', key: msg.key } }).catch(() => {});
    } catch (e) {
      console.error(`Command ${cmd} error:`, e.message);
      await sock.sendMessage(from, { react: { text: '❌', key: msg.key } }).catch(() => {});
    }
  });

  sock.ev.on('group-participants.update', async (anu) => {
    if (anu.action === 'add') {
      await commands.welcome.handleJoinEvent(sock, anu.id, anu.participants).catch(() => {});
    }
  });
}

process.on('uncaughtException', (err) => console.error('[Uncaught]', err.message));
process.on('unhandledRejection', (r) => console.error('[Unhandled]', r));

startBot();
