import { createDb } from './db/client';
import { loadConfig } from './config';
import { convertExistingRecordings } from './jobs/convert-recordings';
import { createAudioConverter } from './services/audio-convert';
import { createStorage } from './services/storage';

/**
 * One-time: converts existing recordings to small, seekable AAC.
 *
 *   node dist/convert-recordings.js --dry-run            # how many would be converted
 *   node dist/convert-recordings.js                      # convert, keep the originals
 *   node dist/convert-recordings.js --delete-originals   # convert and delete the originals
 *
 * On Railway: open the api service's shell (railway ssh), or `railway run` from a machine
 * with ffmpeg installed. Safe to stop and re-run.
 */
const args = new Set(process.argv.slice(2));
const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
try {
  const result = await convertExistingRecordings({
    db,
    storage: createStorage(config),
    converter: createAudioConverter({
      enabled: true,
      ffmpegPath: config.FFMPEG_PATH,
      ffprobePath: config.FFPROBE_PATH,
    }),
    dryRun: args.has('--dry-run'),
    deleteOriginals: args.has('--delete-originals'),
    onProgress: (line) => console.warn(line),
  });
  console.warn(JSON.stringify(result));
} finally {
  await pool.end();
}
