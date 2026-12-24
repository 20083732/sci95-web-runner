/**
 * SCI95 Dual-Buffer & Multi-Window Graphics Engine
 */
import { parseBMP, createBlank8 } from "./bmp.js";

const DITHER_ORDER = [
  [0, 4, 2, 6],
  [5, 1, 7, 3],
];

export class GraphicsEngine {
  constructor(stageEl, onPointerEvent, logFn) {
    this.stageEl = stageEl;
    this.onPointerEvent = onPointerEvent || (() => {});
    this.log = logFn || (() => {});

    this.desktopW = 640;
    this.desktopH = 480;

    this.buf8 = new Array(32).fill(null);
    this.win24 = new Array(16).fill(null);
    this.snapshots = new Array(32).fill(null);

    this.zCounter = 10;
    this.mouseByWin = new Map();
    this.lastMouse = { winId: 0, x: 0, y: 0 };
  }

  reset() {
    this.buf8.fill(null);
    this.snapshots.fill(null);
    for (let i = 0; i < 16; i++) {
      this.destroyWindow(i);
    }
    this.zCounter = 10;
    this.mouseByWin.clear();
    this.lastMouse = { winId: 0, x: 0, y: 0 };
  }

  setDesktopSize(w, h) {
    this.desktopW = w;
    this.desktopH = h;
    this.stageEl.style.width = w + "px";
    this.stageEl.style.height = h + "px";
  }

  _ensureWindow(winId, w = 640, h = 480) {
    let win = this.win24[winId];
    if (win) return win;

    const el = document.createElement("div");
    el.className = winId === 0 ? "sci-win sci-win-main" : "sci-win sci-win-float";
    el.dataset.winId = String(winId);
    el.style.display = "none";
    el.style.zIndex = String(++this.zCounter);

    let titleEl = null;
    if (winId !== 0) {
      const bar = document.createElement("div");
      bar.className = "sci-titlebar";
      titleEl = document.createElement("span");
      titleEl.className = "sci-title-text";
      titleEl.textContent = "Window " + winId;
      bar.appendChild(titleEl);
      el.appendChild(bar);
      this._makeDraggable(el, bar, winId);
    }

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.className = "sci-canvas";
    el.appendChild(canvas);

    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);

    this.stageEl.appendChild(el);

    win = {
      id: winId,
      el,
      titleEl,
      canvas,
      ctx,
      title: winId === 0 ? "SCI95" : "Window " + winId,
      x: 0,
      y: 0,
      width: w,
      height: h,
      visible: false,
      opened: false,
      style: 0,
      fgColor: [255, 255, 255],
      bgColor: [0, 0, 0],
      opaqueText: false,
      fontSize: 16,
      fontBold: false,
      fontItalic: false,
      fontFamily: '"MS Gothic", "MS PGothic", "Hiragino Kaku Gothic ProN", "Noto Sans JP", monospace',
      pixelBuf: null,
      pixelDirty: false,
    };

    this._bindCanvasEvents(win);
    this.win24[winId] = win;
    return win;
  }

  _bindCanvasEvents(win) {
    const getCoords = (ev) => {
      const rect = win.canvas.getBoundingClientRect();
      const sx = win.width / (rect.width || 1);
      const sy = win.height / (rect.height || 1);
      return {
        x: Math.floor((ev.clientX - rect.left) * sx),
        y: Math.floor((ev.clientY - rect.top) * sy),
      };
    };

    win.canvas.addEventListener("mousemove", (ev) => {
      const pt = getCoords(ev);
      this.mouseByWin.set(win.id, pt);
      this.lastMouse = { winId: win.id, x: pt.x, y: pt.y };
      this.onPointerEvent("move", win.id, pt.x, pt.y, 0);
    });

    win.canvas.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const pt = getCoords(ev);
      this.mouseByWin.set(win.id, pt);
      this.lastMouse = { winId: win.id, x: pt.x, y: pt.y };
      const btn = ev.button === 2 ? 2 : 1;
      if (win.id !== 0) win.el.style.zIndex = String(++this.zCounter);
      this.onPointerEvent("down", win.id, pt.x, pt.y, btn);
    });

    win.canvas.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
    });
  }

  _makeDraggable(el, bar, winId) {
    let dragging = false;
    let startX = 0, startY = 0, origX = 0, origY = 0;

    bar.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      const win = this.win24[winId];
      if (!win) return;
      dragging = true;
      win.el.style.zIndex = String(++this.zCounter);
      const stageRect = this.stageEl.getBoundingClientRect();
      const scaleX = this.desktopW / (stageRect.width || 1);
      const scaleY = this.desktopH / (stageRect.height || 1);
      startX = ev.clientX * scaleX;
      startY = ev.clientY * scaleY;
      origX = win.x;
      origY = win.y;
      ev.preventDefault();
    });

    window.addEventListener("mousemove", (ev) => {
      if (!dragging) return;
      const win = this.win24[winId];
      if (!win) return;
      const stageRect = this.stageEl.getBoundingClientRect();
      const scaleX = this.desktopW / (stageRect.width || 1);
      const scaleY = this.desktopH / (stageRect.height || 1);
      const nx = Math.round(origX + (ev.clientX * scaleX - startX));
      const ny = Math.round(origY + (ev.clientY * scaleY - startY));
      this.setWindowPos(winId, nx, ny);
    });

    window.addEventListener("mouseup", () => {
      dragging = false;
    });
  }

  _getPixels(win) {
    if (!win.pixelBuf || win.pixelBuf.width !== win.width || win.pixelBuf.height !== win.height) {
      win.pixelBuf = win.ctx.getImageData(0, 0, win.width, win.height);
    }
    return win.pixelBuf;
  }

  _commitPixels(win) {
    if (win && win.pixelBuf && win.pixelDirty) {
      win.ctx.putImageData(win.pixelBuf, 0, 0);
      win.pixelDirty = false;
    }
  }

  flushAll() {
    for (let i = 0; i < 16; i++) {
      if (this.win24[i] && this.win24[i].pixelDirty) {
        this._commitPixels(this.win24[i]);
      }
    }
  }

  _invalidatePixelCache(win) {
    win.pixelBuf = null;
    win.pixelDirty = false;
  }

  createWindow(winId, style = 0) {
    const win = this._ensureWindow(winId, winId === 0 ? this.desktopW : 320, winId === 0 ? this.desktopH : 160);
    win.style = style;
    return win;
  }

  openWindow(winId) {
    const win = this._ensureWindow(winId);
    win.opened = true;
    return win;
  }

  destroyWindow(winId) {
    if (winId === 0xff) {
      for (let i = 15; i >= 0; i--) this.destroyWindow(i);
      return;
    }
    const win = this.win24[winId];
    if (!win) return;
    if (win.el && win.el.parentNode) win.el.parentNode.removeChild(win.el);
    this.win24[winId] = null;
  }

  showWindow(winId, mode) {
    const win = this._ensureWindow(winId);
    const vis = mode !== 0;
    win.visible = vis;
    win.el.style.display = vis ? "block" : "none";
    if (vis) {
      win.el.style.zIndex = String(winId === 0 ? 1 : ++this.zCounter);
      this._commitPixels(win);
    }
  }

  setWindowTitle(winId, title) {
    const win = this._ensureWindow(winId);
    win.title = title;
    if (win.titleEl) win.titleEl.textContent = title;
  }

  setWindowPos(winId, x, y) {
    const win = this._ensureWindow(winId);
    if (x === 0x7fff || y === 0x7fff) {
      win.x = Math.max(0, Math.floor((this.desktopW - win.width) / 2));
      win.y = Math.max(0, Math.floor((this.desktopH - win.height) / 2));
    } else {
      win.x = x;
      win.y = y;
    }
    win.el.style.left = win.x + "px";
    win.el.style.top = win.y + "px";
  }

  setWindowSize(winId, w, h) {
    const win = this._ensureWindow(winId, w, h);
    if (w <= 0 || h <= 0) return;
    if (win.width === w && win.height === h) return;
    this._commitPixels(win);
    const prev = document.createElement("canvas");
    prev.width = win.width;
    prev.height = win.height;
    prev.getContext("2d").drawImage(win.canvas, 0, 0);

    win.width = w;
    win.height = h;
    win.canvas.width = w;
    win.canvas.height = h;
    win.ctx.imageSmoothingEnabled = false;
    win.ctx.fillStyle = "#000000";
    win.ctx.fillRect(0, 0, w, h);
    win.ctx.drawImage(prev, 0, 0);
    this._invalidatePixelCache(win);
  }

  activateWindow(winId) {
    const win = this.win24[winId];
    if (win && win.visible) {
      win.el.style.zIndex = String(winId === 0 ? 1 : ++this.zCounter);
    }
  }

  async loadImageToSlot(depth, slot, url, name) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`图片加载失败 (${res.status}): ${name}`);
    const ab = await res.arrayBuffer();
    const bmp = parseBMP(ab);

    if (depth === 8) {
      this.buf8[slot] = bmp;
      this.log("gfx", `BUF8[${slot}] <- ${name} (${bmp.width}x${bmp.height}, ${bmp.bpp}bpp)`);
    } else {
      const win = this._ensureWindow(slot, bmp.width, bmp.height);
      if (win.width !== bmp.width || win.height !== bmp.height) {
        win.width = bmp.width;
        win.height = bmp.height;
        win.canvas.width = bmp.width;
        win.canvas.height = bmp.height;
      }
      const imgData = new ImageData(new Uint8ClampedArray(bmp.rgba), bmp.width, bmp.height);
      win.ctx.putImageData(imgData, 0, 0);
      win.pixelBuf = imgData;
      win.pixelDirty = false;
      this.log("gfx", `WIN24[${slot}] <- ${name} (${bmp.width}x${bmp.height}, ${bmp.bpp}bpp)`);
    }
  }

  allocBuffer(depth, slot, w, h) {
    if (w <= 0 || h <= 0) return;
    if (depth === 8) {
      this.buf8[slot] = createBlank8(w, h);
    } else {
      this._ensureWindow(slot, w, h);
      this.setWindowSize(slot, w, h);
    }
  }

  freeBuffer(depth, slot) {
    if (depth === 8) {
      this.buf8[slot] = null;
    } else if (this.win24[slot]) {
      this.win24[slot].ctx.clearRect(0, 0, this.win24[slot].width, this.win24[slot].height);
      this._invalidatePixelCache(this.win24[slot]);
    }
  }

  getSize(depth, slot) {
    if (depth === 8) {
      const b = this.buf8[slot];
      return b ? [b.width, b.height] : [0, 0];
    }
    const w = this.win24[slot];
    return w ? [w.width, w.height] : [0, 0];
  }

  clearPlane(depth, slot, color8, color24) {
    if (depth === 8) {
      const b = this.buf8[slot];
      if (!b || !b.indices) return;
      b.indices.fill(color8 & 0xff);
      const r = b.palette[(color8 & 0xff) * 4];
      const g = b.palette[(color8 & 0xff) * 4 + 1];
      const bl = b.palette[(color8 & 0xff) * 4 + 2];
      for (let i = 0; i < b.rgba.length; i += 4) {
        b.rgba[i] = r; b.rgba[i + 1] = g; b.rgba[i + 2] = bl; b.rgba[i + 3] = 255;
      }
      return;
    }
    const win = this._ensureWindow(slot);
    this._commitPixels(win);
    const r = color24 & 0xff, g = (color24 >> 8) & 0xff, b = (color24 >> 16) & 0xff;
    win.ctx.fillStyle = `rgb(${r},${g},${b})`;
    win.ctx.fillRect(0, 0, win.width, win.height);
    this._invalidatePixelCache(win);
  }

  setPixel(depth, slot, x, y, color8, color24) {
    if (depth === 8) {
      const b = this.buf8[slot];
      if (!b || x < 0 || y < 0 || x >= b.width || y >= b.height) return;
      const i = y * b.width + x;
      if (b.indices) b.indices[i] = color8 & 0xff;
      const p4 = (color8 & 0xff) * 4;
      b.rgba[i * 4] = b.palette[p4];
      b.rgba[i * 4 + 1] = b.palette[p4 + 1];
      b.rgba[i * 4 + 2] = b.palette[p4 + 2];
      b.rgba[i * 4 + 3] = 255;
      return;
    }
    const win = this._ensureWindow(slot);
    const img = this._getPixels(win);
    if (x < 0 || y < 0 || x >= win.width || y >= win.height) return;
    const o = (y * win.width + x) * 4;
    img.data[o] = color24 & 0xff;
    img.data[o + 1] = (color24 >> 8) & 0xff;
    img.data[o + 2] = (color24 >> 16) & 0xff;
    img.data[o + 3] = 255;
    win.pixelDirty = true;
  }

  drawLine(depth, slot, x1, y1, x2, y2, color8, color24) {
    if (depth === 8) {
      let dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
      let sx = x1 < x2 ? 1 : -1, sy = y1 < y2 ? 1 : -1, err = dx - dy;
      let cx = x1, cy = y1;
      while (true) {
        this.setPixel(8, slot, cx, cy, color8, color24);
        if (cx === x2 && cy === y2) break;
        const e2 = err * 2;
        if (e2 > -dy) { err -= dy; cx += sx; }
        if (e2 < dx) { err += dx; cy += sy; }
      }
      return;
    }
    const win = this._ensureWindow(slot);
    this._commitPixels(win);
    const r = color24 & 0xff, g = (color24 >> 8) & 0xff, b = (color24 >> 16) & 0xff;
    win.ctx.strokeStyle = `rgb(${r},${g},${b})`;
    win.ctx.lineWidth = 1;
    win.ctx.beginPath();
    win.ctx.moveTo(x1 + 0.5, y1 + 0.5);
    win.ctx.lineTo(x2 + 0.5, y2 + 0.5);
    win.ctx.stroke();
    this._invalidatePixelCache(win);
  }

  drawRect(depth, slot, mode, x, y, w, h, color8, color24, pat = 0xffff) {
    if (w <= 0 || h <= 0) return;
    if (depth === 8) {
      const b = this.buf8[slot];
      if (!b) return;
      const c = color8 & 0xff;
      const r = b.palette[c * 4], g = b.palette[c * 4 + 1], bl = b.palette[c * 4 + 2];
      for (let yy = y; yy < y + h && yy < b.height; yy++) {
        if (yy < 0) continue;
        for (let xx = x; xx < x + w && xx < b.width; xx++) {
          if (xx < 0) continue;
          if (mode === 0 && xx !== x && xx !== x + w - 1 && yy !== y && yy !== y + h - 1) continue;
          if (mode === 2) {
            const bit = ((yy & 3) * 4) + (xx & 3);
            if (((pat >> bit) & 1) === 0) continue;
          }
          const i = yy * b.width + xx;
          if (b.indices) b.indices[i] = c;
          b.rgba[i * 4] = r; b.rgba[i * 4 + 1] = g; b.rgba[i * 4 + 2] = bl; b.rgba[i * 4 + 3] = 255;
        }
      }
      return;
    }

    const win = this._ensureWindow(slot);
    const r = color24 & 0xff, g = (color24 >> 8) & 0xff, b = (color24 >> 16) & 0xff;
    if (mode === 2) {
      const img = this._getPixels(win);
      const d = img.data;
      for (let yy = y; yy < y + h && yy < win.height; yy++) {
        if (yy < 0) continue;
        for (let xx = x; xx < x + w && xx < win.width; xx++) {
          if (xx < 0) continue;
          const bit = ((yy & 3) * 4) + (xx & 3);
          if (((pat >> bit) & 1) === 0) continue;
          const o = (yy * win.width + xx) * 4;
          d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255;
        }
      }
      win.pixelDirty = true;
      return;
    }

    this._commitPixels(win);
    if (mode === 0) {
      win.ctx.strokeStyle = `rgb(${r},${g},${b})`;
      win.ctx.lineWidth = 1;
      win.ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
    } else {
      win.ctx.fillStyle = `rgb(${r},${g},${b})`;
      win.ctx.fillRect(x, y, w, h);
    }
    this._invalidatePixelCache(win);
  }

  blit8to24(winId, bufId, dx, dy, sx, sy, w, h, transpIdx = -1) {
    const src = this.buf8[bufId];
    if (!src) return;
    const win = this._ensureWindow(winId);
    const img = this._getPixels(win);
    const dst = img.data;

    const bw = w > 0 ? w : src.width;
    const bh = h > 0 ? h : src.height;

    for (let row = 0; row < bh; row++) {
      const syy = sy + row;
      const dyy = dy + row;
      if (syy < 0 || syy >= src.height || dyy < 0 || dyy >= win.height) continue;
      for (let col = 0; col < bw; col++) {
        const sxx = sx + col;
        const dxx = dx + col;
        if (sxx < 0 || sxx >= src.width || dxx < 0 || dxx >= win.width) continue;
        const si = syy * src.width + sxx;
        if (transpIdx >= 0 && src.indices && src.indices[si] === transpIdx) continue;
        const s4 = si * 4;
        const d4 = (dyy * win.width + dxx) * 4;
        dst[d4] = src.rgba[s4];
        dst[d4 + 1] = src.rgba[s4 + 1];
        dst[d4 + 2] = src.rgba[s4 + 2];
        dst[d4 + 3] = 255;
      }
    }
    win.pixelDirty = true;
  }

  tile8to24(winId, bufId) {
    const src = this.buf8[bufId];
    if (!src || src.width === 0 || src.height === 0) return;
    const win = this._ensureWindow(winId);
    const img = this._getPixels(win);
    const dst = img.data;
    for (let y = 0; y < win.height; y++) {
      const sy = y % src.height;
      for (let x = 0; x < win.width; x++) {
        const sx = x % src.width;
        const s4 = (sy * src.width + sx) * 4;
        const d4 = (y * win.width + x) * 4;
        dst[d4] = src.rgba[s4];
        dst[d4 + 1] = src.rgba[s4 + 1];
        dst[d4 + 2] = src.rgba[s4 + 2];
        dst[d4 + 3] = 255;
      }
    }
    win.pixelDirty = true;
  }

  copy8to8(dstId, srcId, transpIdx = -1) {
    const src = this.buf8[srcId];
    const dst = this.buf8[dstId];
    if (!src || !dst) return;
    const w = Math.min(src.width, dst.width);
    const h = Math.min(src.height, dst.height);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const si = y * src.width + x;
        const di = y * dst.width + x;
        if (transpIdx >= 0 && transpIdx < 256 && src.indices && src.indices[si] === transpIdx) continue;
        if (src.indices && dst.indices) dst.indices[di] = src.indices[si];
        dst.rgba[di * 4] = src.rgba[si * 4];
        dst.rgba[di * 4 + 1] = src.rgba[si * 4 + 1];
        dst.rgba[di * 4 + 2] = src.rgba[si * 4 + 2];
        dst.rgba[di * 4 + 3] = 255;
      }
    }
  }

  saveRect(slot, winId, x, y, w, h) {
    const win = this.win24[winId];
    if (!win || w <= 0 || h <= 0) return;
    this._commitPixels(win);
    const cx = Math.max(0, Math.min(x, win.width - 1));
    const cy = Math.max(0, Math.min(y, win.height - 1));
    const cw = Math.min(w, win.width - cx);
    const ch = Math.min(h, win.height - cy);
    if (cw <= 0 || ch <= 0) return;
    this.snapshots[slot] = {
      winId,
      x: cx,
      y: cy,
      data: win.ctx.getImageData(cx, cy, cw, ch),
    };
  }

  restoreRect(slot, x = 0xffff, y = 0xffff) {
    const snap = this.snapshots[slot];
    if (!snap) return;
    const win = this.win24[snap.winId];
    if (!win) return;
    this._commitPixels(win);
    const dx = x === 0xffff ? snap.x : x;
    const dy = y === 0xffff ? snap.y : y;
    win.ctx.putImageData(snap.data, dx, dy);
    this._invalidatePixelCache(win);
  }

  freeRect(slot) {
    this.snapshots[slot] = null;
  }

  freeAllRects() {
    this.snapshots.fill(null);
  }

  transitionA(winId, bufId, mode, step, dx, dy, sx, sy, w, h) {
    const src = this.buf8[bufId];
    if (!src) return;
    const win = this._ensureWindow(winId);
    const img = this._getPixels(win);
    const dst = img.data;

    const bw = w > 0 ? Math.min(w, win.width - dx) : Math.min(src.width, win.width - dx);
    const bh = h > 0 ? Math.min(h, win.height - dy) : Math.min(src.height, win.height - dy);
    const st = step & 0xff;

    for (let row = 0; row < bh; row++) {
      const syy = sy + row;
      const dyy = dy + row;
      if (syy < 0 || syy >= src.height || dyy < 0 || dyy >= win.height) continue;
      if (mode === 1 && (row & 3) !== (st & 3)) continue;

      for (let col = 0; col < bw; col++) {
        const sxx = sx + col;
        const dxx = dx + col;
        if (sxx < 0 || sxx >= src.width || dxx < 0 || dxx >= win.width) continue;
        if (mode === 0 && DITHER_ORDER[row & 1][col & 3] !== (st & 7)) continue;

        const s4 = (syy * src.width + sxx) * 4;
        const d4 = (dyy * win.width + dxx) * 4;

        if (mode === 2) {
          const delta = st || 16;
          for (let c = 0; c < 3; c++) {
            const cur = dst[d4 + c];
            const tgt = src.rgba[s4 + c];
            if (cur < tgt) dst[d4 + c] = Math.min(tgt, cur + delta);
            else if (cur > tgt) dst[d4 + c] = Math.max(tgt, cur - delta);
          }
          dst[d4 + 3] = 255;
        } else if (mode === 3) {
          const bit = 1 << (7 - (st & 7));
          for (let c = 0; c < 3; c++) {
            dst[d4 + c] = (dst[d4 + c] & ~bit) | (src.rgba[s4 + c] & bit);
          }
          dst[d4 + 3] = 255;
        } else {
          dst[d4] = src.rgba[s4];
          dst[d4 + 1] = src.rgba[s4 + 1];
          dst[d4 + 2] = src.rgba[s4 + 2];
          dst[d4 + 3] = 255;
        }
      }
    }
    win.pixelDirty = true;
  }

  transitionB(winId, mode, step, x, y, w, h, r, g, b) {
    const win = this._ensureWindow(winId);
    const img = this._getPixels(win);
    const dst = img.data;

    const bw = w > 0 ? Math.min(w, win.width - x) : win.width - x;
    const bh = h > 0 ? Math.min(h, win.height - y) : win.height - y;
    const st = step & 0xff;
    const tgt = [r & 0xff, g & 0xff, b & 0xff];

    for (let row = 0; row < bh; row++) {
      const dyy = y + row;
      if (dyy < 0 || dyy >= win.height) continue;
      if (mode === 1 && (row & 3) !== (st & 3)) continue;

      for (let col = 0; col < bw; col++) {
        const dxx = x + col;
        if (dxx < 0 || dxx >= win.width) continue;
        if (mode === 0 && DITHER_ORDER[row & 1][col & 3] !== (st & 7)) continue;

        const d4 = (dyy * win.width + dxx) * 4;
        if (mode === 2) {
          const delta = st || 16;
          for (let c = 0; c < 3; c++) {
            const cur = dst[d4 + c];
            if (cur < tgt[c]) dst[d4 + c] = Math.min(tgt[c], cur + delta);
            else if (cur > tgt[c]) dst[d4 + c] = Math.max(tgt[c], cur - delta);
          }
          dst[d4 + 3] = 255;
        } else {
          dst[d4] = tgt[0];
          dst[d4 + 1] = tgt[1];
          dst[d4 + 2] = tgt[2];
          dst[d4 + 3] = 255;
        }
      }
    }
    win.pixelDirty = true;
  }

  setTextColors(winId, fgRgb, bgRgb, opaqueFlag) {
    const win = this._ensureWindow(winId);
    win.fgColor = fgRgb;
    win.bgColor = bgRgb;
    if (opaqueFlag !== undefined) win.opaqueText = !!opaqueFlag;
  }

  setTextFont(winId, size, weight, italic) {
    const win = this._ensureWindow(winId);
    if (size > 0) win.fontSize = Math.max(10, Math.min(48, size));
    if (weight > 0) win.fontBold = weight >= 2;
    if (italic > 0) win.fontItalic = italic === 1;
  }

  _applyFont(win) {
    const style = win.fontItalic ? "italic " : "";
    const weight = win.fontBold ? "bold " : "";
    win.ctx.font = `${style}${weight}${win.fontSize}px ${win.fontFamily}`;
    win.ctx.textBaseline = "top";
  }

  measureText(winId, str) {
    const win = this._ensureWindow(winId);
    this._applyFont(win);
    const m = win.ctx.measureText(str);
    return { width: Math.ceil(m.width), height: win.fontSize + 2 };
  }

  drawText(winId, x, y, str, overrideFg = null, overrideBg = null, forceOpaque = null) {
    const win = this._ensureWindow(winId);
    this._commitPixels(win);
    this._applyFont(win);
    const m = win.ctx.measureText(str);
    const tw = Math.ceil(m.width);
    const th = win.fontSize + 2;

    const fg = overrideFg || win.fgColor;
    const bg = overrideBg || win.bgColor;
    const opaque = forceOpaque !== null ? forceOpaque : win.opaqueText;

    if (opaque) {
      win.ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
      win.ctx.fillRect(x, y, tw, th);
    }
    win.ctx.fillStyle = `rgb(${fg[0]},${fg[1]},${fg[2]})`;
    win.ctx.fillText(str, x, y + 1);
    this._invalidatePixelCache(win);
    return { endX: x + tw, endY: y + th, width: tw, height: th };
  }

  clearTextBox(winId, x, y, w, h) {
    const win = this._ensureWindow(winId);
    this._commitPixels(win);
    const bg = win.bgColor;
    win.ctx.fillStyle = `rgb(${bg[0]},${bg[1]},${bg[2]})`;
    win.ctx.fillRect(x, y, w, h);
    this._invalidatePixelCache(win);
  }
}
