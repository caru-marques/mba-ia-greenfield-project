import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';

const execFileAsync = promisify(execFile);

/**
 * Generates a tiny (~2s, 320x240) valid MP4 fixture for real-FFmpeg tests.
 * Returns the absolute path to the generated file.
 */
export async function generateTinyVideo(): Promise<string> {
  const outputPath = join(tmpdir(), `streamtube-fixture-${randomUUID()}.mp4`);
  await execFileAsync(ffmpegStatic!, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=2:size=320x240:rate=10',
    '-pix_fmt',
    'yuv420p',
    outputPath,
  ]);
  return outputPath;
}
