/**
 * SCI95 Audio & Video Manager
 * - WAV SFX & Loop BGM (0x0810/0x0811)
 * - CD-DA Emulation via BGM/*.m4a (0x0820-0x0822)
 * - AVI / MP4 / WebM Video Overlay with legacy AVI auto-skip fallback (0x0830-0x0834)
 */
export class MediaManager {
  constructor(resolver, logFn) {
    this.resolver = resolver;
    this.log = logFn || (() => {});
    this.muted = false;
    this.bgmMuted = false;
    this.wavMuted = false;
    this.autoSkipAvi = false;

    this.wavSlots = new Map();
    this.currentWav = null;
    this.currentWavSlot = -1;

    this.cdTracks = new Map();
    this.cdAudio = new Audio();
    this.cdAudio.preload = "auto";
    this.cdPlaying = false;
    this.currentCdSlot = -1;
    this.cdAudio.addEventListener("ended", () => {
      if (!this.cdAudio.loop) {
        this.cdPlaying = false;
        this.currentCdSlot = -1;
      }
    });

    this.aviSlots = new Map();
    this.aviRects = new Map();
    this.aviWins = new Map();
    this.activeAviSlot = -1;
    this.activeAviVideo = null;
    this.aviOverlayEl = null;
    this.aviFallbackTimer = null;
  }

  bindAviOverlay(overlayEl) {
    this.aviOverlayEl = overlayEl;
  }

  setMuted(m) {
    this.muted = m;
    this._syncVolumes();
  }

  setBgmMuted(m) {
    this.bgmMuted = m;
    this._syncVolumes();
  }

  setWavMuted(m) {
    this.wavMuted = m;
    this._syncVolumes();
  }

  _syncVolumes() {
    this.cdAudio.muted = this.muted || this.bgmMuted;
    if (this.currentWav) {
      this.currentWav.muted = this.muted || this.wavMuted;
    }
    if (this.activeAviVideo) {
      this.activeAviVideo.muted = this.muted;
    }
  }

  loadWav(slot, res, loop) {
    const url = this.resolver.getWavUrl(res);
    this.wavSlots.set(slot, { url, name: res.original_name, loop: !!loop });
    this.log("media", `WAV[${slot}] 载入: ${res.original_name} (loop=${!!loop})`);
  }

  playWav(slot) {
    if (slot === 0x80 || slot === 0xff) {
      this.stopWav();
      return;
    }
    const entry = this.wavSlots.get(slot);
    if (!entry) {
      this.log("warn", `WAV[${slot}] 未加载`);
      return;
    }
    this.stopWav();
    const audio = new Audio(entry.url);
    audio.loop = entry.loop;
    audio.muted = this.muted || this.wavMuted;
    audio.addEventListener("ended", () => {
      if (this.currentWav === audio && !audio.loop) {
        this.currentWav = null;
        this.currentWavSlot = -1;
      }
    });
    this.currentWav = audio;
    this.currentWavSlot = slot;
    audio.play().catch((err) => {
      this.log("warn", `WAV[${slot}] 等待点击解锁音频: ${err.message}`);
    });
    this.log("media", `WAV 播放 [${slot}] ${entry.name}`);
  }

  stopWav() {
    if (this.currentWav) {
      try {
        this.currentWav.pause();
        this.currentWav.currentTime = 0;
      } catch (_) {}
      this.currentWav = null;
      this.currentWavSlot = -1;
    }
  }

  setCdTrack(slot, startTrack, endTrack, loop) {
    this.cdTracks.set(slot, { startTrack, endTrack, loop: !!loop });
    this.log("media", `CD 音轨槽 [${slot}] = Track ${startTrack}..${endTrack} (loop=${!!loop})`);
  }

  playCd(slot) {
    if (slot === 0x80 || slot === 0xff || slot === 0) {
      this.stopCd();
      return;
    }
    const def = this.cdTracks.get(slot) || { startTrack: slot, endTrack: slot, loop: true };
    const resolved = this.resolver.resolveBgmTrack(def.startTrack);
    if (!resolved) {
      this.log("warn", `BGM Track ${def.startTrack} 未在 BGM/ 目录找到`);
      return;
    }
    this.cdAudio.pause();
    this.cdAudio.src = resolved.url;
    this.cdAudio.loop = def.loop;
    this.cdAudio.muted = this.muted || this.bgmMuted;
    this.cdPlaying = true;
    this.currentCdSlot = slot;
    this.cdAudio.play().catch((err) => {
      this.log("warn", `BGM[${slot}] (${resolved.name}) 等待交互解锁: ${err.message}`);
    });
    this.log("media", `BGM(CD-DA) 播放槽 [${slot}] Track ${def.startTrack} -> ${resolved.name}`);
  }

  stopCd() {
    try {
      this.cdAudio.pause();
      this.cdAudio.currentTime = 0;
    } catch (_) {}
    this.cdPlaying = false;
    this.currentCdSlot = -1;
  }

  loadAvi(slot, res, loop) {
    const candidates = this.resolver.getAviCandidates(res);
    this.aviSlots.set(slot, { res, candidates, loop: !!loop });
    this.log("media", `AVI[${slot}] 载入: ${res.original_name}`);
  }

  setAviRect(slot, x, y, w, h) {
    this.aviRects.set(slot, { x, y, w, h });
  }

  setAviWin(slot, winId) {
    this.aviWins.set(slot, winId);
  }

  playAvi(slot) {
    this.stopAvi();
    const entry = this.aviSlots.get(slot);
    if (!entry) return;

    if (this.autoSkipAvi) {
      this.log("media", `AVI[${slot}] ${entry.res.original_name} 已自动跳过`);
      return;
    }

    const overlay = this.aviOverlayEl;
    if (!overlay) return;

    this.activeAviSlot = slot;
    const rect = this.aviRects.get(slot) || { x: 0, y: 0, w: 640, h: 480 };
    overlay.innerHTML = "";
    overlay.style.display = "flex";
    overlay.style.left = rect.x + "px";
    overlay.style.top = rect.y + "px";
    overlay.style.width = (rect.w || 640) + "px";
    overlay.style.height = (rect.h || 480) + "px";

    const tryCandidate = (idx) => {
      if (this.activeAviSlot !== slot) return;
      if (idx >= entry.candidates.length) {
        this.log("warn", `AVI[${slot}] 浏览器不支持原生旧版 AVI 编码，1.2 秒后自动继续`);
        overlay.innerHTML = `
          <div class="avi-fallback">
            <div class="avi-badge">LEGACY VIDEO</div>
            <div class="avi-name">${entry.res.original_name}</div>
            <div class="avi-hint">浏览器无法直接解码 1997 年 AVI 编码，即将自动跳过…<br>（点击立即跳过，或使用 ffmpeg 转为同名 .mp4 放入 AVI/）</div>
          </div>`;
        overlay.onclick = () => this.stopAvi();
        this.aviFallbackTimer = setTimeout(() => this.stopAvi(), 1200);
        return;
      }

      const cand = entry.candidates[idx];
      const video = document.createElement("video");
      video.src = cand.url;
      video.autoplay = true;
      video.playsInline = true;
      video.loop = entry.loop;
      video.muted = this.muted;
      video.style.width = "100%";
      video.style.height = "100%";
      video.style.objectFit = "contain";

      video.addEventListener("ended", () => {
        if (!video.loop) this.stopAvi();
      });
      video.addEventListener("error", () => {
        tryCandidate(idx + 1);
      });
      video.addEventListener("click", () => this.stopAvi());

      overlay.innerHTML = "";
      overlay.appendChild(video);
      this.activeAviVideo = video;
      video.play().catch(() => {
        video.muted = true;
        video.play().catch(() => tryCandidate(idx + 1));
      });
    };

    tryCandidate(0);
  }

  stopAvi(slot = -1) {
    if (slot !== -1 && slot !== 0x80 && slot !== 0xff && this.activeAviSlot !== slot) return;
    if (this.aviFallbackTimer) {
      clearTimeout(this.aviFallbackTimer);
      this.aviFallbackTimer = null;
    }
    if (this.activeAviVideo) {
      try {
        this.activeAviVideo.pause();
        this.activeAviVideo.src = "";
      } catch (_) {}
      this.activeAviVideo = null;
    }
    if (this.aviOverlayEl) {
      this.aviOverlayEl.style.display = "none";
      this.aviOverlayEl.innerHTML = "";
      this.aviOverlayEl.onclick = null;
    }
    this.activeAviSlot = -1;
  }

  pauseAvi() {
    if (this.activeAviVideo) {
      if (this.activeAviVideo.paused) this.activeAviVideo.play().catch(() => {});
      else this.activeAviVideo.pause();
    }
  }

  getStatusMask() {
    let m = 0;
    if (this.currentWav && !this.currentWav.paused) m |= 1;
    if (this.cdPlaying && !this.cdAudio.paused) m |= 4;
    if (this.activeAviSlot !== -1) m |= 8;
    return m;
  }

  isAviPlaying(slot) {
    return this.activeAviSlot === slot ? 1 : 0;
  }

  stopAll() {
    this.stopWav();
    this.stopCd();
    this.stopAvi();
  }
}
