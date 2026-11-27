import { deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface PngChunk {
  type: string;
  data: Uint8Array;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function isPngBuffer(buf: Uint8Array): boolean {
  if (buf.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export function readPngChunks(buf: Uint8Array): PngChunk[] {
  if (!isPngBuffer(buf)) {
    throw new Error('Invalid PNG signature');
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const chunks: PngChunk[] = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      buf[offset + 4],
      buf[offset + 5],
      buf[offset + 6],
      buf[offset + 7],
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk ${type}`);
    }
    const data = buf.slice(dataStart, dataEnd);
    const expectedCrc = view.getUint32(dataEnd, false);
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) {
      throw new Error(`Corrupt CRC32 in PNG chunk ${type}`);
    }
    chunks.push({ type, data });
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }
  return chunks;
}

export function writePngChunks(chunks: PngChunk[]): Uint8Array {
  let total = 8;
  for (const ch of chunks) {
    total += 12 + ch.data.length;
  }
  const out = new Uint8Array(total);
  out.set(PNG_SIGNATURE, 0);
  const view = new DataView(out.buffer);
  let offset = 8;
  for (const ch of chunks) {
    if (ch.type.length !== 4) {
      throw new Error(`Invalid PNG chunk type: ${ch.type}`);
    }
    view.setUint32(offset, ch.data.length, false);
    for (let i = 0; i < 4; i++) {
      out[offset + 4 + i] = ch.type.charCodeAt(i);
    }
    out.set(ch.data, offset + 8);
    const crc = crc32(out.subarray(offset + 4, offset + 8 + ch.data.length));
    view.setUint32(offset + 8 + ch.data.length, crc, false);
    offset += 12 + ch.data.length;
  }
  return out;
}

function decodeTextChunk(data: Uint8Array): { keyword: string; text: string } | null {
  const sep = data.indexOf(0);
  if (sep <= 0) return null;
  const keyword = Buffer.from(data.subarray(0, sep)).toString('latin1');
  const text = Buffer.from(data.subarray(sep + 1)).toString('latin1');
  return { keyword, text };
}

function decodeITXtChunk(data: Uint8Array): { keyword: string; text: string } | null {
  const kwEnd = data.indexOf(0);
  if (kwEnd <= 0 || kwEnd + 3 >= data.length) return null;
  const keyword = Buffer.from(data.subarray(0, kwEnd)).toString('latin1');
  const compressionFlag = data[kwEnd + 1];
  // skip compressionMethod at kwEnd + 2
  let idx = kwEnd + 3;
  const langEnd = data.indexOf(0, idx);
  if (langEnd < 0) return null;
  idx = langEnd + 1;
  const transEnd = data.indexOf(0, idx);
  if (transEnd < 0) return null;
  idx = transEnd + 1;
  const rawBytes = data.subarray(idx);
  const payload = compressionFlag === 1 ? inflateSync(rawBytes) : rawBytes;
  const text = Buffer.from(payload).toString('utf8');
  return { keyword, text };
}

function encodeTextChunk(keyword: string, text: string): PngChunk {
  const kwBytes = Buffer.from(keyword, 'latin1');
  const txtBytes = Buffer.from(text, 'latin1');
  const data = new Uint8Array(kwBytes.length + 1 + txtBytes.length);
  data.set(kwBytes, 0);
  data[kwBytes.length] = 0;
  data.set(txtBytes, kwBytes.length + 1);
  return { type: 'tEXt', data };
}

export interface DecodedPngMetadata {
  rawJson: Record<string, unknown>;
  format: 'ccv3' | 'chara';
}

export function extractCharacterFromPng(buf: Uint8Array): DecodedPngMetadata {
  const chunks = readPngChunks(buf);
  const textMap = new Map<string, string>();
  for (const ch of chunks) {
    if (ch.type === 'tEXt') {
      const parsed = decodeTextChunk(ch.data);
      if (parsed) textMap.set(parsed.keyword.toLowerCase(), parsed.text);
    } else if (ch.type === 'iTXt') {
      const parsed = decodeITXtChunk(ch.data);
      if (parsed) textMap.set(parsed.keyword.toLowerCase(), parsed.text);
    }
  }

  const ccv3Raw = textMap.get('ccv3');
  if (ccv3Raw) {
    const jsonStr = Buffer.from(ccv3Raw, 'base64').toString('utf8');
    return { rawJson: JSON.parse(jsonStr) as Record<string, unknown>, format: 'ccv3' };
  }

  const charaRaw = textMap.get('chara');
  if (charaRaw) {
    const jsonStr = Buffer.from(charaRaw, 'base64').toString('utf8');
    return { rawJson: JSON.parse(jsonStr) as Record<string, unknown>, format: 'chara' };
  }

  throw new Error('PNG does not contain embedded chara or ccv3 character data');
}

export function embedCharacterIntoPng(
  basePng: Uint8Array,
  v2Payload: Record<string, unknown>,
  v3Payload?: Record<string, unknown>,
): Uint8Array {
  const chunks = readPngChunks(basePng);
  const filtered = chunks.filter((ch) => {
    if (ch.type !== 'tEXt' && ch.type !== 'iTXt') return true;
    const parsed = ch.type === 'tEXt' ? decodeTextChunk(ch.data) : decodeITXtChunk(ch.data);
    if (!parsed) return true;
    const kw = parsed.keyword.toLowerCase();
    return kw !== 'chara' && kw !== 'ccv3';
  });

  const iendIndex = filtered.findIndex((c) => c.type === 'IEND');
  const insertAt = iendIndex >= 0 ? iendIndex : filtered.length;

  const newChunks: PngChunk[] = [];
  const v2Base64 = Buffer.from(JSON.stringify(v2Payload), 'utf8').toString('base64');
  newChunks.push(encodeTextChunk('chara', v2Base64));

  if (v3Payload) {
    const v3Base64 = Buffer.from(JSON.stringify(v3Payload), 'utf8').toString('base64');
    newChunks.push(encodeTextChunk('ccv3', v3Base64));
  }

  const merged = [
    ...filtered.slice(0, insertAt),
    ...newChunks,
    ...filtered.slice(insertAt),
  ];
  return writePngChunks(merged);
}

/**
 * Generates a valid gradient PNG container using Node zlib deflate
 * so newly created or JSON-imported cards can always export as V2/V3 PNGs.
 */
export function createPlaceholderPng(
  width = 128,
  height = 128,
  accent: [number, number, number] = [94, 108, 224],
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    const fy = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x++) {
      const fx = x / Math.max(1, width - 1);
      const px = rowStart + 1 + x * 4;
      const dist = Math.hypot(fx - 0.5, fy - 0.42);
      const glow = Math.max(0, 1 - dist * 1.45);
      raw[px] = Math.min(255, Math.round(18 + accent[0] * (0.35 + glow * 0.65)));
      raw[px + 1] = Math.min(255, Math.round(20 + accent[1] * (0.35 + glow * 0.65)));
      raw[px + 2] = Math.min(255, Math.round(32 + accent[2] * (0.4 + glow * 0.6)));
      raw[px + 3] = 255;
    }
  }

  const idat = deflateSync(raw);
  return writePngChunks([
    { type: 'IHDR', data: ihdr },
    { type: 'IDAT', data: new Uint8Array(idat) },
    { type: 'IEND', data: new Uint8Array(0) },
  ]);
}
