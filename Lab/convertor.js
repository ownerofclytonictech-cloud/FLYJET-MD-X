const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegStatic = require('ffmpeg-static');
const crypto = require('crypto');

ffmpeg.setFfmpegPath(ffmpegStatic);

async function toAudio(buffer, ext) {
  const tmpDir = path.join(__dirname, '../temp');
  if (!fsSync.existsSync(tmpDir)) await fs.mkdir(tmpDir, { recursive: true });
  const id = crypto.randomBytes(8).toString('hex');
  const inputPath = path.join(tmpDir, `${id}_in.${ext}`);
  const outputPath = path.join(tmpDir, `${id}_out.mp3`);
  try {
    await fs.writeFile(inputPath, buffer);
    await new Promise((resolve, reject) => {
      ffmpeg(inputPath).audioCodec('libmp3lame').audioBitrate(128).toFormat('mp3')
        .on('end', resolve).on('error', reject).save(outputPath);
    });
    return await fs.readFile(outputPath);
  } catch (err) {
    return buffer;
  } finally {
    try {
      if (fsSync.existsSync(inputPath)) await fs.unlink(inputPath);
      if (fsSync.existsSync(outputPath)) await fs.unlink(outputPath);
    } catch (e) {}
  }
}

module.exports = { toAudio };
