const settings = require('../settings');
const { jidNormalizedUser } = require('@whiskeysockets/baileys');

function isOwner(senderId) {
  if (!senderId) return false;
  const ownerNum = settings?.ownerNumber || process.env.OWNER_NUMBER || '263775814192';
  const owner = `${ownerNum}@s.whatsapp.net`;
  return jidNormalizedUser(senderId) === jidNormalizedUser(owner);
}

module.exports = isOwner;
