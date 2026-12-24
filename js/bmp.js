/**
 * Pure JavaScript Windows BMP Decoder (8-bit Paletted & 24/32-bit RGB)
 * Preserves 8-bit palette indices so transparent color-key blits work accurately.
 */
export function parseBMP(arrayBuffer) {
  const dv = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);

  if (dv.byteLength < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    throw new Error("无效的 BMP 文件头");
  }

  const pixelOffset = dv.getUint32(10, true);
  const headerSize = dv.getUint32(14, true);
  const width = dv.getInt32(18, true);
  const rawHeight = dv.getInt32(22, true);
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  const bpp = dv.getUint16(28, true);
  const compression = dv.getUint32(30, true);
  const colorsUsed = dv.getUint32(46, true);

  if (compression !== 0) {
    throw new Error("不支持的 BMP 压缩类型: " + compression);
  }
  if (bpp !== 8 && bpp !== 24 && bpp !== 32) {
    throw new Error("不支持的 BMP 色深: " + bpp + "bpp");
  }

  const rgba = new Uint8ClampedArray(width * height * 4);

  if (bpp === 8) {
    const palCount = colorsUsed > 0 ? Math.min(colorsUsed, 256) : 256;
    const palette = new Uint8Array(256 * 4);
    const palStart = 14 + headerSize;
    for (let i = 0; i < palCount; i++) {
      const p = palStart + i * 4;
      palette[i * 4 + 0] = bytes[p + 2];
      palette[i * 4 + 1] = bytes[p + 1];
      palette[i * 4 + 2] = bytes[p + 0];
      palette[i * 4 + 3] = 255;
    }

    const indices = new Uint8Array(width * height);
    const stride = (width + 3) & ~3;

    for (let y = 0; y < height; y++) {
      const srcRow = topDown ? y : (height - 1 - y);
      const srcBase = pixelOffset + srcRow * stride;
      const dstRow = y * width;
      for (let x = 0; x < width; x++) {
        const idx = bytes[srcBase + x];
        indices[dstRow + x] = idx;
        const p4 = idx * 4;
        const d4 = (dstRow + x) * 4;
        rgba[d4 + 0] = palette[p4 + 0];
        rgba[d4 + 1] = palette[p4 + 1];
        rgba[d4 + 2] = palette[p4 + 2];
        rgba[d4 + 3] = 255;
      }
    }
    return { width, height, bpp: 8, indices, palette, rgba };
  }

  const bytesPerPx = bpp === 32 ? 4 : 3;
  const stride = (width * bytesPerPx + 3) & ~3;
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : (height - 1 - y);
    const srcBase = pixelOffset + srcRow * stride;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const s = srcBase + x * bytesPerPx;
      const d4 = (dstRow + x) * 4;
      rgba[d4 + 0] = bytes[s + 2];
      rgba[d4 + 1] = bytes[s + 1];
      rgba[d4 + 2] = bytes[s + 0];
      rgba[d4 + 3] = 255;
    }
  }
  return { width, height, bpp, indices: null, palette: null, rgba };
}

export function createBlank8(width, height) {
  const palette = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    palette[i * 4 + 3] = 255;
  }
  return {
    width,
    height,
    bpp: 8,
    indices: new Uint8Array(width * height),
    palette,
    rgba: new Uint8ClampedArray(width * height * 4),
  };
}
