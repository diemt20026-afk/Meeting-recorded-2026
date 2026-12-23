export function stripExtension(fileName: string): { base: string; ext: string } {
  const lastDot = fileName.lastIndexOf('.');
  if (lastDot <= 0) {
    return { base: fileName || 'recording', ext: 'webm' };
  }
  return {
    base: fileName.slice(0, lastDot),
    ext: fileName.slice(lastDot + 1),
  };
}

export function buildSplitFileName(
  baseName: string,
  partNumber: number,
  ext: string
): string {
  const cleanBase = (baseName || 'meeting_recording')
    .replace(/-\d+$/, '')
    .trim();
  const cleanExt = (ext || 'wav').replace(/^\./, '');
  return `${cleanBase}-${partNumber}.${cleanExt}`;
}

function encodeWavFromFloat32Mono(
  samples: Float32Array,
  sampleRate: number
): ArrayBuffer {
  const byteLength = 44 + samples.length * 2;
  const buffer = new ArrayBuffer(byteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff,
      true
    );
    offset += 2;
  }

  return buffer;
}

function downmixAndResampleTo16kMono(audioBuffer: AudioBuffer): Float32Array {
  const targetRate = 16000;
  const numChannels = audioBuffer.numberOfChannels;
  const srcLength = audioBuffer.length;
  const srcRate = audioBuffer.sampleRate;

  // Mix all channels to mono
  const mono = new Float32Array(srcLength);
  for (let ch = 0; ch < numChannels; ch++) {
    const channelData = audioBuffer.getChannelData(ch);
    for (let i = 0; i < srcLength; i++) {
      mono[i] += channelData[i] / numChannels;
    }
  }

  if (srcRate === targetRate) {
    return mono;
  }

  const targetLength = Math.max(1, Math.round((srcLength * targetRate) / srcRate));
  const resampled = new Float32Array(targetLength);
  const ratio = srcRate / targetRate;

  for (let i = 0; i < targetLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = mono[idx] ?? 0;
    const s1 = mono[Math.min(idx + 1, srcLength - 1)] ?? s0;
    resampled[i] = s0 + (s1 - s0) * frac;
  }

  return resampled;
}

export async function splitAudioFileToParts(
  file: File,
  maxBytesPerPart: number,
  onProgress?: (percent: number) => void
): Promise<{ files: File[]; totalDurationSeconds: number }> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;

  const ctx = new AudioCtx();
  try {
    onProgress?.(10);
    const arrayBuffer = await file.arrayBuffer();
    onProgress?.(35);
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    onProgress?.(60);

    const targetRate = 16000;
    const mono16k = downmixAndResampleTo16kMono(decoded);
    const totalDurationSeconds = Math.round(decoded.duration || 0);

    // Reserve 44 bytes for WAV header + small safety margin
    const maxDataBytes = Math.max(32000, maxBytesPerPart - 1024);
    const maxSamplesPerPart = Math.floor(maxDataBytes / 2);

    const { base } = stripExtension(file.name);
    const parts: File[] = [];

    let offset = 0;
    let partIndex = 1;
    while (offset < mono16k.length) {
      const end = Math.min(offset + maxSamplesPerPart, mono16k.length);
      const slice = mono16k.subarray(offset, end);
      const wavBuffer = encodeWavFromFloat32Mono(slice, targetRate);
      const partName = buildSplitFileName(base, partIndex, 'wav');
      parts.push(new File([wavBuffer], partName, { type: 'audio/wav' }));
      offset = end;
      partIndex += 1;
      onProgress?.(Math.min(98, 60 + Math.round((offset / mono16k.length) * 38)));
    }

    onProgress?.(100);
    return { files: parts, totalDurationSeconds };
  } finally {
    await ctx.close().catch(() => {});
  }
}
