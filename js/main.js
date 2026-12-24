import { AssetResolver } from "./config.js";
import { GraphicsEngine } from "./graphics.js";
import { MediaManager } from "./audio.js";
import { SciVM } from "./vm.js";

const STATE_LABELS = ["RUN", "WAIT", "MARK", "TEXT", "MENU", "BTN", "MODAL"];

const els = {
  stageWrap: document.getElementById("stage-wrap"),
  stage: document.getElementById("sci-stage"),
  aviOverlay: document.getElementById("avi-overlay"),
  bootCover: document.getElementById("boot-cover"),
  bootStatus: document.getElementById("boot-status"),
  btnStartBig: document.getElementById("btn-start-big"),

  btnBoot: document.getElementById("btn-boot"),
  btnPause: document.getElementById("btn-pause"),
  btnStep: document.getElementById("btn-step"),
  btnSkipText: document.getElementById("btn-skip-text"),
  btnSkipAvi: document.getElementById("btn-skip-avi"),
  btnMuteBgm: document.getElementById("btn-mute-bgm"),
  btnMuteWav: document.getElementById("btn-mute-wav"),
  btnDebugToggle: document.getElementById("btn-debug-toggle"),
  selDesktop: document.getElementById("sel-desktop"),
  selScale: document.getElementById("sel-scale"),

  debugDrawer: document.getElementById("debug-drawer"),
  invGrid: document.getElementById("inv-grid"),
  taskTable: document.getElementById("task-table-body"),
  varView: document.getElementById("var-view"),
  traceView: document.getElementById("trace-view"),
  logView: document.getElementById("log-view"),
  btnClearLog: document.getElementById("btn-clear-log"),
  statusBar: document.getElementById("status-bar"),

  modalBackdrop: document.getElementById("modal-backdrop"),
  modalTitle: document.getElementById("modal-title"),
  modalBody: document.getElementById("modal-body"),
  modalInput: document.getElementById("modal-input"),
  modalButtons: document.getElementById("modal-buttons"),
};

let resolver = null;
let gfx = null;
let media = null;
let vm = null;
let lastFrameTime = 0;
let accumMs = 0;
let rafId = 0;
let lastDebugUpdate = 0;

function addLog(kind, msg) {
  const line = document.createElement("div");
  line.className = "log-line log-" + kind;
  const t = new Date().toTimeString().slice(0, 8);
  line.textContent = `[${t}] ${msg}`;
  els.logView.appendChild(line);
  while (els.logView.childNodes.length > 260) {
    els.logView.removeChild(els.logView.firstChild);
  }
  els.logView.scrollTop = els.logView.scrollHeight;
}

function showModal(kind, opts) {
  return new Promise((resolve) => {
    els.modalTitle.textContent = opts.title || "SCI95";
    els.modalBody.textContent = kind === "input" ? (opts.prompt || "") : (opts.body || "");
    els.modalButtons.innerHTML = "";

    if (kind === "input") {
      els.modalInput.style.display = "block";
      els.modalInput.value = opts.initial || "";
      const okBtn = document.createElement("button");
      okBtn.className = "win95-btn";
      okBtn.textContent = "OK";
      okBtn.onclick = () => {
        els.modalBackdrop.style.display = "none";
        resolve(els.modalInput.value);
      };
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "win95-btn";
      cancelBtn.textContent = "Cancel";
      cancelBtn.onclick = () => {
        els.modalBackdrop.style.display = "none";
        resolve(null);
      };
      els.modalButtons.append(okBtn, cancelBtn);
    } else {
      els.modalInput.style.display = "none";
      const btnType = opts.btnType || 0;
      const defs = btnType === 1
        ? [{ label: "はい (Yes)", val: 0 }, { label: "いいえ (No)", val: 1 }]
        : btnType === 2
        ? [{ label: "OK", val: 0 }, { label: "キャンセル", val: 1 }]
        : [{ label: "OK", val: 0 }];
      for (const d of defs) {
        const b = document.createElement("button");
        b.className = "win95-btn";
        b.textContent = d.label;
        b.onclick = () => {
          els.modalBackdrop.style.display = "none";
          resolve(d.val);
        };
        els.modalButtons.appendChild(b);
      }
    }

    els.modalBackdrop.style.display = "flex";
    if (kind === "input") els.modalInput.focus();
  });
}

function applyStageScale() {
  const mode = els.selScale.value;
  let scale = 1;
  if (mode === "fit") {
    const pad = 28;
    const availW = Math.max(320, els.stageWrap.clientWidth - pad);
    const availH = Math.max(240, els.stageWrap.clientHeight - pad);
    scale = Math.min(availW / gfx.desktopW, availH / gfx.desktopH, 2.0);
  } else {
    scale = parseFloat(mode) || 1;
  }
  els.stage.style.transform = `scale(${scale.toFixed(4)})`;
}

function renderInventory() {
  els.invGrid.innerHTML = "";
  const cats = [
    ["ir", "剧本 IR (ISD_decomplied)"],
    ["bin", "剧本原始内存 (ISD_unpacked)"],
    ["img", "图像 (IBM_unpacked)"],
    ["wav", "音效 (WAV)"],
    ["bgm", "音乐 (BGM)"],
    ["avi", "视频 (AVI)"],
  ];

  if (!resolver.useApi) {
    els.invGrid.innerHTML = `<div class="inv-note">静态模式（未通过 serve.py 启动），按默认目录名直接请求。建议使用 <code>python serve.py</code> 获得自动目录识别与日文路径兼容。</div>`;
    return;
  }

  for (const [key, label] of cats) {
    const dir = resolver.inventory.dirs[key];
    const cnt = (resolver.inventory.files[key] || []).length;
    const chip = document.createElement("div");
    chip.className = "inv-chip " + (dir && cnt > 0 ? "ok" : "miss");
    chip.innerHTML = `<span class="inv-label">${label}</span><span class="inv-val">${dir ? `${dir} (${cnt})` : "未找到"}</span>`;
    els.invGrid.appendChild(chip);
  }
}

function updateDebugger() {
  if (!vm) return;

  // Status bar
  const activeCount = vm.tasks.filter((t) => t.active).length;
  const statusText = !vm.running
    ? (vm.halted ? "HALTED" : "READY")
    : vm.paused ? "PAUSED" : (vm.busyAsync ? "LOADING..." : "RUNNING");
  els.statusBar.textContent = `${statusText} | Tick: ${vm.tickCount} | Active Tasks: ${activeCount} | Desktop: ${gfx.desktopW}x${gfx.desktopH} | Mouse: (${gfx.lastMouse.x}, ${gfx.lastMouse.y})`;

  if (els.debugDrawer.classList.contains("collapsed")) return;

  // Task table
  els.taskTable.innerHTML = "";
  for (const t of vm.tasks) {
    if (!t.active) continue;
    const scr = vm.scripts.get(t.scriptId);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>T${t.id}</td>
      <td>${scr ? scr.name : t.scriptId}</td>
      <td>0x${t.pc.toString(16).toUpperCase().padStart(4, "0")}</td>
      <td><span class="st-pill st-${t.state}">${STATE_LABELS[t.state] || t.state}</span></td>
      <td>W${t.gfx.win24}/B${t.gfx.buf8}</td>`;
    els.taskTable.appendChild(tr);
  }

  // Non-zero globals & strings
  const gPairs = [];
  for (let i = 0; i < 64; i++) {
    if (vm.G[i] !== 0) gPairs.push(`G[${i}]=${vm.G[i]}`);
  }
  const sPairs = [];
  for (let i = 0; i < 32; i++) {
    if (vm.S[i]) sPairs.push(`S[${i}]=${JSON.stringify(vm.S[i])}`);
  }
  els.varView.textContent =
    (gPairs.length ? gPairs.join("  ") : "(G[0..63] 全为 0)") +
    (sPairs.length ? "\n" + sPairs.join("\n") : "");

  // Trace
  els.traceView.textContent = vm.recentTrace.slice(-14).join("\n");
}

function mainLoop(now) {
  rafId = requestAnimationFrame(mainLoop);
  if (!lastFrameTime) lastFrameTime = now;
  const dt = Math.min(100, now - lastFrameTime);
  lastFrameTime = now;

  if (vm && vm.running && !vm.paused && !vm.busyAsync) {
    accumMs += dt;
    const stepMs = Math.max(12, vm.frameSpeed || 16);
    if (accumMs >= stepMs) {
      accumMs = accumMs % stepMs;
      vm.tick().catch((err) => {
        addLog("err", "VM 运行异常: " + err.message);
        console.error(err);
      });
    }
  }

  if (now - lastDebugUpdate > 150) {
    lastDebugUpdate = now;
    updateDebugger();
  }
}

async function startBoot() {
  els.bootCover.style.display = "none";
  els.btnPause.textContent = "暂停";
  try {
    await vm.boot(0);
    updateDebugger();
  } catch (err) {
    els.bootCover.style.display = "flex";
    els.bootStatus.textContent = "启动失败: " + err.message;
    addLog("err", "启动失败: " + err.message);
  }
}

async function initApp() {
  resolver = new AssetResolver();
  try {
    await resolver.init();
  } catch (err) {
    els.bootStatus.textContent = err.message;
    els.btnStartBig.disabled = true;
    els.btnBoot.disabled = true;
    els.statusBar.textContent = "MISSING MANIFEST (BYOA)";
    addLog("err", err.message);
    return;
  }

  gfx = new GraphicsEngine(
    els.stage,
    (kind, winId, x, y, btn) => {
      if (vm) vm.pushPointerEvent(kind, winId, x, y, btn);
    },
    addLog
  );
  gfx.setDesktopSize(640, 480);

  media = new MediaManager(resolver, addLog);
  media.bindAviOverlay(els.aviOverlay);

  vm = new SciVM(resolver, gfx, media, { showModal }, addLog);

  renderInventory();
  applyStageScale();
  window.addEventListener("resize", applyStageScale);

  // Ready state
  const irCnt = resolver.useApi ? (resolver.inventory.files.ir || []).length : "?";
  const imgCnt = resolver.useApi ? (resolver.inventory.files.img || []).length : "?";
  const bgmCnt = resolver.useApi ? (resolver.inventory.files.bgm || []).length : "?";
  els.bootStatus.textContent = resolver.useApi
    ? `已就绪：剧本 ${irCnt} 份 / 图像 ${imgCnt} 张 / BGM ${bgmCnt} 首`
    : "静态模式就绪，点击下方按钮启动 TASK0";

  // Controls
  els.btnStartBig.onclick = startBoot;
  els.btnBoot.onclick = startBoot;

  els.btnPause.onclick = () => {
    if (!vm.running) return;
    vm.paused = !vm.paused;
    els.btnPause.textContent = vm.paused ? "继续" : "暂停";
    els.btnPause.classList.toggle("active", vm.paused);
    updateDebugger();
  };

  els.btnStep.onclick = async () => {
    if (!vm.running) return;
    vm.paused = true;
    els.btnPause.textContent = "继续";
    els.btnPause.classList.add("active");
    await vm.stepSingle();
    updateDebugger();
  };

  els.btnSkipText.onclick = () => {
    vm.setTextSkip(!vm.textSkip);
    els.btnSkipText.classList.toggle("active", vm.textSkip);
  };

  els.btnSkipAvi.onclick = () => {
    media.autoSkipAvi = !media.autoSkipAvi;
    els.btnSkipAvi.classList.toggle("active", media.autoSkipAvi);
    if (media.autoSkipAvi) media.stopAvi();
  };

  els.btnMuteBgm.onclick = () => {
    media.setBgmMuted(!media.bgmMuted);
    els.btnMuteBgm.classList.toggle("active", media.bgmMuted);
  };

  els.btnMuteWav.onclick = () => {
    media.setWavMuted(!media.wavMuted);
    els.btnMuteWav.classList.toggle("active", media.wavMuted);
  };

  els.btnDebugToggle.onclick = () => {
    els.debugDrawer.classList.toggle("collapsed");
    els.btnDebugToggle.classList.toggle("active", !els.debugDrawer.classList.contains("collapsed"));
    setTimeout(applyStageScale, 30);
    updateDebugger();
  };

  els.selDesktop.onchange = () => {
    const [w, h] = els.selDesktop.value.split("x").map(Number);
    gfx.setDesktopSize(w, h);
    applyStageScale();
  };

  els.selScale.onchange = applyStageScale;
  els.btnClearLog.onclick = () => { els.logView.innerHTML = ""; };

  // Keyboard bindings
  window.addEventListener("keydown", (ev) => {
    if (els.modalBackdrop.style.display === "flex") return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      if (media.activeAviSlot !== -1) media.stopAvi();
      else vm.pushKeyEvent(0x0d);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      if (media.activeAviSlot !== -1) media.stopAvi();
      else vm.pushKeyEvent(0x1b);
    } else if (ev.key === "Control") {
      vm.setTextSkip(true);
      els.btnSkipText.classList.add("active");
    }
  });

  window.addEventListener("keyup", (ev) => {
    if (ev.key === "Control") {
      vm.setTextSkip(false);
      els.btnSkipText.classList.remove("active");
    }
  });

  rafId = requestAnimationFrame(mainLoop);
}

initApp();
