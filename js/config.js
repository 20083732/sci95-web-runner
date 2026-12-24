/**
 * Asset & Manifest Resolver for SCI95 Web Runner
 */
export class AssetResolver {
  constructor() {
    this.manifest = null;
    this.byId = new Map();
    this.inventory = null;
    this.useApi = false;
    this.staticRoots = {
      ir: ["ISD_decomplied", "ISD_decompiled"],
      bin: ["ISD_unpacked"],
      img: ["IBM_unpacked"],
      wav: ["WAV"],
      bgm: ["BGM"],
      avi: ["AVI"],
    };
    this.resolvedIrDir = "ISD_decomplied";
    this.bgmFiles = [];
    this.aviFiles = [];
  }

  async init() {
    const res = await fetch("manifest.json");
    if (!res.ok) {
      if (res.status === 404) {
        throw new Error(
          "未检测到本地 manifest.json（BYOA 模式）。请先使用离线提取工具从原版 .lst 生成 manifest.json，并放置于运行器目录或上一级素材目录（字段格式可参考 manifest.example.json）。"
        );
      }
      throw new Error("无法加载 manifest.json (HTTP " + res.status + ")");
    }
    this.manifest = await res.json();
    if (!this.manifest || !Array.isArray(this.manifest.resources)) {
      throw new Error("manifest.json 格式无效：缺少 resources 数组（请对照 manifest.example.json 检查）。");
    }
    for (const r of this.manifest.resources) {
      this.byId.set(r.id, r);
    }

    try {
      const invRes = await fetch("/api/inventory");
      if (invRes.ok) {
        this.inventory = await invRes.json();
        this.useApi = true;
        this.bgmFiles = (this.inventory.files && this.inventory.files.bgm) || [];
        this.aviFiles = (this.inventory.files && this.inventory.files.avi) || [];
      }
    } catch (_) {
      this.useApi = false;
    }

    if (!this.useApi) {
      for (const dir of this.staticRoots.ir) {
        try {
          const probe = await fetch(encodeURI(dir + "/TASK0_ir.json"), { method: "HEAD" });
          if (probe.ok) {
            this.resolvedIrDir = dir;
            break;
          }
        } catch (_) {}
      }
    }
    return this;
  }

  getResource(id) {
    return this.byId.get(id) || null;
  }

  _assetUrl(cat, filename) {
    if (this.useApi) {
      return "/assets/" + cat + "/" + encodeURIComponent(filename);
    }
    const base = cat === "ir" ? this.resolvedIrDir : this.staticRoots[cat][0];
    return base + "/" + encodeURIComponent(filename);
  }

  getScriptIrUrl(res) {
    return this._assetUrl("ir", res.stem + "_ir.json");
  }

  getScriptBinUrl(res) {
    return this._assetUrl("bin", res.stem + "_unpacked.bin");
  }

  getImageUrl(res) {
    if (this.useApi && this.inventory && this.inventory.files && this.inventory.files.img) {
      const lower = res.stem.toLowerCase();
      const match = this.inventory.files.img.find((f) => {
        const fl = f.toLowerCase();
        return fl === lower + ".bmp" || fl === lower + ".png";
      });
      if (match) return this._assetUrl("img", match);
    }
    return this._assetUrl("img", res.stem + ".bmp");
  }

  getWavUrl(res) {
    return this._assetUrl("wav", res.original_name);
  }

  getAviCandidates(res) {
    const stem = res.stem.toLowerCase();
    const out = [];
    if (this.useApi && this.aviFiles.length > 0) {
      const exts = [".mp4", ".webm", ".m4v", ".mov", ".avi"];
      for (const ext of exts) {
        const hit = this.aviFiles.find((f) => f.toLowerCase() === stem + ext);
        if (hit) out.push({ url: this._assetUrl("avi", hit), name: hit, ext });
      }
    } else {
      for (const ext of [".mp4", ".webm", ".avi"]) {
        out.push({ url: this._assetUrl("avi", res.stem + ext), name: res.stem + ext, ext });
      }
    }
    return out;
  }

  resolveBgmTrack(trackNum) {
    if (this.useApi && this.bgmFiles.length > 0) {
      const audioFiles = this.bgmFiles.filter((f) => /\.(m4a|aac|mp3|ogg|wav|flac)$/i.test(f));
      const byNum = new Map();
      for (const f of audioFiles) {
        const m = f.match(/(\d+)/);
        if (m) {
          const num = parseInt(m[1], 10);
          if (!byNum.has(num)) byNum.set(num, f);
        }
      }
      if (byNum.has(trackNum)) {
        const hit = byNum.get(trackNum);
        return { url: this._assetUrl("bgm", hit), name: hit };
      }
      if (trackNum >= 2 && byNum.has(trackNum - 1)) {
        const hit = byNum.get(trackNum - 1);
        return { url: this._assetUrl("bgm", hit), name: hit };
      }
      const idx = Math.max(0, Math.min(audioFiles.length - 1, trackNum >= 2 ? trackNum - 2 : trackNum - 1));
      if (audioFiles[idx]) {
        return { url: this._assetUrl("bgm", audioFiles[idx]), name: audioFiles[idx] };
      }
      return null;
    }
    const pad2 = String(trackNum).padStart(2, "0");
    return { url: this._assetUrl("bgm", pad2 + ".m4a"), name: pad2 + ".m4a" };
  }
}
