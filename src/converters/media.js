// Audio and video (beta) with ffmpeg.wasm, single-threaded core (no SharedArrayBuffer,
// so it works on static hosting without COOP/COEP headers). The FFmpeg core is
// GPL-2.0-or-later and is a separate, unmodified ~32 MB file that is only
// downloaded when an audio/video conversion is started.

import { register } from '../registry.js';
import { ConvertError, LIMITS, outName } from '../util.js';
import { vendorUrl } from '../libs.js';

const AUDIO = ['mp3', 'wav', 'ogg', 'm4a', 'flac'];
const VIDEO = ['mp4', 'mov', 'webm', 'mkv'];
const EXT = { mp3: 'mp3', wav: 'wav', ogg: 'ogg', m4a: 'm4a', flac: 'flac', mp4: 'mp4', mov: 'mov', webm: 'webm', mkv: 'mkv', gif: 'gif' };
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm', gif: 'image/gif' };

let instance = null;

async function getFfmpeg() {
  if (instance) return instance;
  const { FFmpeg } = await import(vendorUrl('ffmpeg-ffmpeg-0.12.15/index.js'));
  const ff = new FFmpeg();
  await ff.load({
    coreURL: vendorUrl('ffmpeg-core-0.12.10/ffmpeg-core.js'),
    wasmURL: vendorUrl('ffmpeg-core-0.12.10/ffmpeg-core.wasm'),
  });
  instance = ff;
  return ff;
}

function dropInstance() {
  if (instance) { try { instance.terminate(); } catch { /* ignore */ } }
  instance = null;
}

/** Builds the ffmpeg arguments for one conversion. Exported for tests. */
export function ffmpegArgs(from, to, opts = {}) {
  const abr = `${Number(opts.bitrate) || 192}k`;
  const crf = { small: '32', balanced: '28', better: '23' }[opts.videoQuality] || '28';
  const audioOnly = ['-vn', '-map_metadata', '-1'];
  switch (to) {
    case 'mp3': return [...audioOnly, '-c:a', 'libmp3lame', '-b:a', abr];
    case 'wav': return [...audioOnly, '-c:a', 'pcm_s16le'];
    case 'ogg': return [...audioOnly, '-c:a', 'libvorbis', '-b:a', abr];
    case 'm4a': return [...audioOnly, '-c:a', 'aac', '-b:a', abr];
    case 'flac': return [...audioOnly, '-c:a', 'flac'];
    case 'mp4': return ['-map_metadata', '-1', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', crf, '-pix_fmt', 'yuv420p',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart'];
    case 'webm': return ['-map_metadata', '-1', '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-crf', String(Number(crf) - 18), '-b:v', '1M',
      '-c:a', 'libvorbis', '-b:a', '128k'];
    case 'gif': {
      const fps = Math.min(30, Math.max(1, Number(opts.gifFps) || 10));
      const width = Math.min(1280, Math.max(16, Number(opts.gifWidth) || 480));
      const secs = Math.max(0, Number(opts.gifSeconds) || 0);
      return [...(secs ? ['-t', String(secs)] : []), '-an', '-vf', `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0'];
    }
    default: throw new ConvertError('unsupportedTarget', { detail: to });
  }
}

const LABEL = (en, uz, ru) => ({ en, uz, ru });

const common = {
  env: 'main', // ffmpeg.wasm runs in its own Worker
  beta: true,
  chainable: false,
  chainStart: false,
  labels: {
    mp4: LABEL('MP4 (H.264)', 'MP4 (H.264)', 'MP4 (H.264)'),
    webm: LABEL('WebM (VP8)', 'WebM (VP8)', 'WebM (VP8)'),
    gif: LABEL('GIF animation', 'GIF animatsiya', 'GIF-анимация'),
  },
  note: LABEL(
    'Audio and video run on FFmpeg in your browser: it downloads a 32 MB component once and can be slow.',
    'Audio va video brauzerdagi FFmpeg bilan bajariladi: bir marta 32 MB qism yuklanadi va sekin ishlashi mumkin.',
    'Аудио и видео обрабатываются FFmpeg в браузере: один раз загружается компонент 32 МБ, работа может быть медленной.',
  ),
  options: [
    { id: 'bitrate', type: 'select', default: '192', choices: ['128', '192', '256', '320'], targets: ['mp3', 'ogg', 'm4a'],
      label: LABEL('Audio bitrate, kbit/s', 'Audio bitreyt, kbit/s', 'Битрейт аудио, кбит/с') },
    { id: 'videoQuality', type: 'select', default: 'balanced', choices: ['small', 'balanced', 'better'], targets: ['mp4', 'webm'],
      choiceLabels: {
        small: LABEL('Smaller file', 'Kichikroq fayl', 'Меньше размер'),
        balanced: LABEL('Balanced', 'O‘rtacha', 'Сбалансированно'),
        better: LABEL('Better quality', 'Yaxshiroq sifat', 'Лучше качество'),
      },
      label: LABEL('Video quality', 'Video sifati', 'Качество видео') },
    { id: 'gifWidth', type: 'number', min: 16, max: 1280, step: 1, default: 480, targets: ['gif'],
      label: LABEL('GIF width, px', 'GIF eni, px', 'Ширина GIF, px') },
    { id: 'gifFps', type: 'number', min: 1, max: 30, step: 1, default: 10, targets: ['gif'],
      label: LABEL('GIF frames per second', 'GIF kadr/soniya', 'Кадров в секунду (GIF)') },
    { id: 'gifSeconds', type: 'number', min: 0, max: 600, step: 1, default: 10, targets: ['gif'],
      label: LABEL('GIF length, seconds (0 = whole video)', 'GIF davomiyligi, soniya (0 = butun video)', 'Длина GIF, секунд (0 = всё видео)') },
  ],
  async convert(input, target, opts, ctx) {
    if (target === input.format) throw new ConvertError('unsupportedTarget', { detail: target });
    if (input.blob.size > LIMITS.maxInputBytes) throw new ConvertError('fileTooLarge', { maxMb: Math.round(LIMITS.maxInputBytes / 1048576) });
    let ff;
    try {
      ff = await getFfmpeg();
    } catch (e) {
      dropInstance();
      throw new ConvertError('libLoad', { detail: e && e.message });
    }
    const inName = `input.${EXT[input.format] || 'bin'}`;
    const outFile = `output.${EXT[target]}`;
    const log = [];
    const onLog = ({ message }) => { log.push(message); if (log.length > 40) log.shift(); };
    const onProgress = ({ progress }) => { if (progress >= 0 && progress <= 1) ctx.progress(progress); };
    ff.on('log', onLog);
    ff.on('progress', onProgress);
    try {
      await ff.writeFile(inName, new Uint8Array(await input.blob.arrayBuffer()));
      const code = await ff.exec(['-hide_banner', '-nostdin', '-y', '-i', inName, ...ffmpegArgs(input.format, target, opts), outFile]);
      if (code !== 0) throw new ConvertError('mediaFailed', { detail: log.filter((l) => /error|invalid|not|unknown/i.test(l)).slice(-2).join(' ').slice(0, 200) });
      const data = await ff.readFile(outFile);
      if (!data || !data.length) throw new ConvertError('mediaFailed');
      return [{ name: outName(input.name, EXT[target]), blob: new Blob([data], { type: MIME[target] || 'application/octet-stream' }) }];
    } catch (e) {
      if (e instanceof ConvertError) throw e;
      dropInstance(); // the wasm heap may be in a bad state (e.g. out of memory)
      throw new ConvertError('mediaFailed', { detail: e && e.message });
    } finally {
      ff.off('log', onLog);
      ff.off('progress', onProgress);
      if (instance) {
        try { await ff.deleteFile(inName); } catch { /* not created */ }
        try { await ff.deleteFile(outFile); } catch { /* not created */ }
      }
    }
  },
};

register({ ...common, id: 'audio', from: AUDIO, to: AUDIO });
register({ ...common, id: 'video', from: VIDEO, to: ['mp3', 'wav', 'mp4', 'webm', 'gif'] });
