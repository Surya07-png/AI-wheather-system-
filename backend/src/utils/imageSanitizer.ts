import { BadRequestError } from '../utils/errors.js';

export type ImageType = 'jpeg' | 'png' | 'webp';

export interface ValidatedImage {
  type: ImageType;
  ext: string;
  mimeType: string;
  cleanBuffer: Buffer;
}

/**
 * Inspects real file magic bytes (never trusts filename or MIME header alone).
 */
export function detectImageType(buf: Buffer): ImageType | null {
  if (buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }

  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  return null;
}

/**
 * Strips EXIF, GPS, XMP, IPTC, and text metadata chunks from JPEG/PNG/WebP buffers.
 */
function stripJpegMetadata(buf: Buffer): Buffer {
  const chunks: Buffer[] = [buf.subarray(0, 2)]; // Keep SOI (FF D8)
  let offset = 2;

  while (offset + 1 < buf.length) {
    if (buf[offset] !== 0xff) {
      throw new BadRequestError('Corrupted JPEG image stream');
    }
    // Skip padding 0xFF bytes
    while (offset < buf.length && buf[offset] === 0xff) {
      offset++;
    }
    if (offset >= buf.length) break;

    const marker = buf[offset];
    offset++;

    // Start of Scan (DA) or End of Image (D9): copy remainder verbatim
    if (marker === 0xda) {
      chunks.push(Buffer.from([0xff, marker]), buf.subarray(offset));
      break;
    }
    if (marker === 0xd9) {
      chunks.push(Buffer.from([0xff, marker]));
      break;
    }
    // Standalone markers (RST0-RST7, TEM) have no length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(Buffer.from([0xff, marker]));
      continue;
    }

    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      throw new BadRequestError('Invalid JPEG segment length');
    }

    // Strip APP1..APP15 (E1..EF: EXIF, GPS, XMP, ICC/IPTC) and COM (FE)
    const shouldStrip = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!shouldStrip) {
      chunks.push(Buffer.from([0xff, marker]), buf.subarray(offset, offset + segLen));
    }

    offset += segLen;
  }

  return Buffer.concat(chunks);
}

function stripPngMetadata(buf: Buffer): Buffer {
  const STRIP_CHUNKS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt']);
  const chunks: Buffer[] = [buf.subarray(0, 8)]; // PNG signature
  let offset = 8;

  while (offset + 12 <= buf.length) {
    const dataLen = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const totalLen = 12 + dataLen; // 4 len + 4 type + data + 4 crc
    if (offset + totalLen > buf.length) {
      throw new BadRequestError('Corrupted PNG chunk');
    }
    if (!STRIP_CHUNKS.has(type)) {
      chunks.push(buf.subarray(offset, offset + totalLen));
    }
    offset += totalLen;
    if (type === 'IEND') break;
  }

  return Buffer.concat(chunks);
}

function stripWebpMetadata(buf: Buffer): Buffer {
  const subChunks: Buffer[] = [];
  let offset = 12;

  while (offset + 8 <= buf.length) {
    const fourCC = buf.subarray(offset, offset + 4).toString('ascii');
    const payloadSize = buf.readUInt32LE(offset + 4);
    const paddedSize = payloadSize + (payloadSize % 2);
    const totalLen = 8 + paddedSize;
    if (offset + 8 + payloadSize > buf.length) {
      throw new BadRequestError('Corrupted WebP chunk');
    }

    if (fourCC !== 'EXIF' && fourCC !== 'XMP ') {
      const slice = Buffer.from(buf.subarray(offset, Math.min(buf.length, offset + totalLen)));
      if (fourCC === 'VP8X' && slice.length >= 12) {
        // Clear EXIF (bit 3: 0x08) and XMP (bit 2: 0x04) metadata flags in VP8X
        slice[8] = slice[8] & ~0x0c;
      }
      subChunks.push(slice);
    }

    offset += totalLen;
  }

  const body = Buffer.concat(subChunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

export function validateAndSanitizeImage(buf: Buffer): ValidatedImage {
  const type = detectImageType(buf);
  if (!type) {
    throw new BadRequestError('Only valid JPG, PNG, or WebP images are allowed');
  }

  if (type === 'jpeg') {
    return {
      type,
      ext: 'jpg',
      mimeType: 'image/jpeg',
      cleanBuffer: stripJpegMetadata(buf),
    };
  }
  if (type === 'png') {
    return {
      type,
      ext: 'png',
      mimeType: 'image/png',
      cleanBuffer: stripPngMetadata(buf),
    };
  }
  return {
    type,
    ext: 'webp',
    mimeType: 'image/webp',
    cleanBuffer: stripWebpMetadata(buf),
  };
}
