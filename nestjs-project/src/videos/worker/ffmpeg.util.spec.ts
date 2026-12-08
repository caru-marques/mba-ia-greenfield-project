import { execFile } from 'node:child_process';
import { generateThumbnail, probeMetadata } from './ffmpeg.util';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));
jest.mock('ffmpeg-static', () => '/fake/ffmpeg');
jest.mock('@ffprobe-installer/ffprobe', () => ({
  path: '/fake/ffprobe',
  version: '0.0.0',
}));

const mockExecFile = execFile as unknown as jest.Mock;

type ExecFileCallback = (error: null, result: { stdout: string }) => void;

describe('FfmpegUtil', () => {
  beforeEach(() => {
    mockExecFile.mockReset();
  });

  describe('probeMetadata', () => {
    it('invokes ffprobe with json flags and parses duration and streams', async () => {
      mockExecFile.mockImplementation(
        (_file: string, _args: string[], callback: ExecFileCallback) => {
          callback(null, {
            stdout: JSON.stringify({
              format: { duration: '12.9' },
              streams: [{ codec_type: 'video', width: 320 }],
            }),
          });
        },
      );

      const result = await probeMetadata('/tmp/source.mp4');

      expect(mockExecFile).toHaveBeenCalledWith(
        '/fake/ffprobe',
        [
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          '/tmp/source.mp4',
        ],
        expect.any(Function),
      );
      expect(result.durationSeconds).toBe(12);
      expect(result.streams).toEqual([{ codec_type: 'video', width: 320 }]);
    });

    it('defaults duration to 0 when format metadata is absent', async () => {
      mockExecFile.mockImplementation(
        (_file: string, _args: string[], callback: ExecFileCallback) => {
          callback(null, { stdout: JSON.stringify({}) });
        },
      );

      const result = await probeMetadata('/tmp/source.mp4');

      expect(result.durationSeconds).toBe(0);
      expect(result.streams).toEqual([]);
    });
  });

  describe('generateThumbnail', () => {
    it('invokes ffmpeg with the thumbnail extraction flags', async () => {
      mockExecFile.mockImplementation(
        (_file: string, _args: string[], callback: ExecFileCallback) => {
          callback(null, { stdout: '' });
        },
      );

      await generateThumbnail('/tmp/source.mp4', '/tmp/thumb.jpg');

      expect(mockExecFile).toHaveBeenCalledWith(
        '/fake/ffmpeg',
        [
          '-y',
          '-ss',
          '1',
          '-i',
          '/tmp/source.mp4',
          '-vf',
          'scale=1280:-2',
          '-frames:v',
          '1',
          '/tmp/thumb.jpg',
        ],
        expect.any(Function),
      );
    });
  });
});
