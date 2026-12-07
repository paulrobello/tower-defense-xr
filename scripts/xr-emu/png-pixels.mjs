import { inflateSync } from 'node:zlib';

/**
 * Minimal PNG reader for the small screenshots the walks sample: 8-bit truecolour RGB or RGBA,
 * not interlaced. Returns the image size and an `rgb(x, y)` sampler.
 */
export function readPng(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw new Error('not a PNG');
  }
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat = [];
  for (let offset = 8; offset + 12 <= buffer.length; ) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 2 ? 3 : data[9] === 6 ? 4 : 0;
      if (data[8] !== 8 || channels === 0 || data[12] !== 0) {
        throw new Error('only 8-bit truecolour, non-interlaced PNG is supported');
      }
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!width || !height || idat.length === 0) throw new Error('incomplete PNG');

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const bytes = Buffer.alloc(height * stride);
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? bytes[y * stride + x - channels] : 0;
      const up = y > 0 ? bytes[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? bytes[(y - 1) * stride + x - channels] : 0;
      const value = raw[cursor];
      cursor += 1;
      let restored;
      switch (filter) {
        case 0:
          restored = value;
          break;
        case 1:
          restored = value + left;
          break;
        case 2:
          restored = value + up;
          break;
        case 3:
          restored = value + ((left + up) >> 1);
          break;
        case 4: {
          const toLeft = Math.abs(up - upLeft);
          const toUp = Math.abs(left - upLeft);
          const toUpLeft = Math.abs(left + up - 2 * upLeft);
          const predictor =
            toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
          restored = value + predictor;
          break;
        }
        default:
          throw new Error(`unsupported PNG filter ${filter}`);
      }
      bytes[y * stride + x] = restored & 255;
    }
  }
  return {
    width,
    height,
    rgb(x, y) {
      const at = (y * width + x) * channels;
      return [bytes[at], bytes[at + 1], bytes[at + 2]];
    },
  };
}
