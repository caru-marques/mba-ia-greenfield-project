import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffprobeInstaller from '@ffprobe-installer/ffprobe';
import ffmpegStatic from 'ffmpeg-static';

const execFileAsync = promisify(execFile);

export interface ProbeResult {
  durationSeconds: number;
  streams: unknown[];
}

export async function probeMetadata(sourcePath: string): Promise<ProbeResult> {
  const { stdout } = await execFileAsync(ffprobeInstaller.path, [
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    sourcePath,
  ]);
  const metadata = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: unknown[];
  };
  const durationSeconds = Math.floor(
    parseFloat(metadata.format?.duration ?? '0'),
  );
  return { durationSeconds, streams: metadata.streams ?? [] };
}

export async function generateThumbnail(
  sourcePath: string,
  outputPath: string,
): Promise<void> {
  await execFileAsync(ffmpegStatic!, [
    '-y',
    '-ss',
    '1',
    '-i',
    sourcePath,
    '-vf',
    'scale=1280:-2',
    '-frames:v',
    '1',
    outputPath,
  ]);
}
