/**
 * SCI95 (Scenario Control System 95) 32-Task Cooperative Virtual Machine
 * Full 156-opcode support with dual-view (IR + raw binary memory) execution.
 */
const SAVE_STORAGE_PREFIX = "sci95_save_";

function createTask(id) {
  return {
    id,
    active: false,
    scriptId: -1,
    pc: 0,
    state: 0, // 0=RUN, 1=WAIT, 2=TEXT_WAIT_MARK, 3=TEXT_OUT, 4=MENU_WAIT, 5=BTN_WAIT, 6=MODAL_WAIT
    waitTicks: 0,
    keyHookPc: 0xffff,
    L: new Uint16Array(32),
    callStack: [],
    loopStack: [],
    gfx: {
      planeMode: 24,
      buf8: 0,
      win24: 0,
      color8: 0,
      color24: 0,
      textX: 0,
      textY: 0,
      boxX: 0,
      boxY: 0,
      boxW: 640,
      boxH: 480,
      autoWrap: true,
      textSpeed: 0,
      textWaitMode: 0,
      charSpace: 0,
      lineSpace: 2,
      textQueue: "",
      textIdx: 0,
      textTick: 0,
      waitMarkBuf: 0,
      waitMarkChars: ["▼", "▽"],
      waitMarkEndX: 0,
      waitMarkEndY: 0,
    },
    btn: {
      flags: 0,
      checkedMask: 0,
      activeMask: 0,
      hoverId: 0xff,
      outIdOp: null,
      outMaskOp: null,
      items: new Array(16).fill(null),
    },
    menu: {
      activeMask: 0,
      hoverId: 0xff,
      outIdOp: null,
      maxX: 0,
      maxY: 0,
      normalFg: [255, 255, 255],
      normalBg: [0, 0, 0],
      hoverFg: [255, 255, 0],
      hoverBg: [0, 0, 128],
      clickFg: [255, 128, 0],
      clickBg: [0, 0, 0],
      items: new Array(16).fill(null),
    },
  };
}

export class SciVM {
  constructor(resolver, gfx, media, uiHooks, logFn) {
    this.resolver = resolver;
    this.gfx = gfx;
    this.media = media;
    this.ui = uiHooks || {};
    this.log = logFn || (() => {});

    this.G = new Uint16Array(64);
    this.S = new Array(128).fill("");
    this.tasks = Array.from({ length: 32 }, (_, i) => createTask(i));

    this.scripts = new Map();
    this.loadingPromises = new Map();

    this.running = false;
    this.paused = false;
    this.busyAsync = false;
    this.halted = false;
    this.tickCount = 0;
    this.frameSpeed = 16;

    this.textSkip = false;
    this.sysMenuEvent = 0;
    this.sysMenuState = 0;

    this.msgBoxTitle = "SCI95";
    this.msgBoxText = "";
    this.aboutInfo = ["Scenario Control System 95", "Version 1.00", ""];

    this.pendingKey = 0;
    this.pendingMouseBtn = 0;
    this.pendingMouseWin = 0;
    this.pendingMouseX = 0;
    this.pendingMouseY = 0;

    this.recentTrace = [];
  }

  reset() {
    this.running = false;
    this.paused = false;
    this.busyAsync = false;
    this.halted = false;
    this.tickCount = 0;
    this.G.fill(0);
    this.S.fill("");
    this.tasks = Array.from({ length: 32 }, (_, i) => createTask(i));
    this.sysMenuEvent = 0;
    this.sysMenuState = 0;
    this.msgBoxTitle = "SCI95";
    this.msgBoxText = "";
    this.pendingKey = 0;
    this.pendingMouseBtn = 0;
    this.recentTrace = [];
    this.gfx.reset();
    this.media.stopAll();
  }

  async boot(startScriptId = 0) {
    this.reset();
    this.log("sys", `正在启动 SCI95 虚拟机，载入入口剧本 ID=${startScriptId}...`);
    await this.loadScript(startScriptId);
    const t0 = this.tasks[0];
    t0.active = true;
    t0.scriptId = startScriptId;
    t0.pc = 0;
    t0.state = 0;
    this.running = true;
    this.log("sys", `TASK[0] 已激活 (${this.scripts.get(startScriptId).name}) @ 0x0000`);
  }

  pushPointerEvent(kind, winId, x, y, btn) {
    this.pendingMouseWin = winId;
    this.pendingMouseX = x;
    this.pendingMouseY = y;
    if (kind === "down") {
      this.pendingMouseBtn = btn;
    }
  }

  pushKeyEvent(keyCode) {
    this.pendingKey = keyCode;
  }

  setTextSkip(enabled) {
    this.textSkip = !!enabled;
    if (enabled) this.sysMenuState |= 1;
    else this.sysMenuState &= ~1;
  }

  triggerSysMenuEvent(code) {
    this.sysMenuEvent = code;
  }

  async loadScript(scriptId) {
    if (this.scripts.has(scriptId)) return this.scripts.get(scriptId);
    if (this.loadingPromises.has("scr_" + scriptId)) {
      return this.loadingPromises.get("scr_" + scriptId);
    }

    const p = (async () => {
      const res = this.resolver.getResource(scriptId);
      if (!res || res.type !== 5) {
        throw new Error(`资源 ID=${scriptId} 不是有效剧本 (type=${res ? res.type : "null"})`);
      }

      const irUrl = this.resolver.getScriptIrUrl(res);
      const irRes = await fetch(irUrl);
      if (!irRes.ok) {
        throw new Error(`无法加载剧本 IR: ${irUrl} (HTTP ${irRes.status})`);
      }
      const ir = await irRes.json();

      let mem = new Uint8Array(ir.byte_size || 0);
      try {
        const binRes = await fetch(this.resolver.getScriptBinUrl(res));
        if (binRes.ok) {
          mem = new Uint8Array(await binRes.arrayBuffer());
        } else if (ir.raw_b64) {
          mem = Uint8Array.from(atob(ir.raw_b64), (c) => c.charCodeAt(0));
        }
      } catch (_) {
        if (ir.raw_b64) {
          mem = Uint8Array.from(atob(ir.raw_b64), (c) => c.charCodeAt(0));
        }
      }

      const pcMap = new Map();
      for (const ins of ir.instructions) {
        pcMap.set(ins.pc, ins);
      }

      const entry = {
        id: scriptId,
        name: res.stem,
        ir,
        pcMap,
        mem,
        dv: new DataView(mem.buffer, mem.byteOffset, mem.byteLength),
      };
      this.scripts.set(scriptId, entry);
      this.log("sys", `剧本载入 [${scriptId}] ${res.original_name} (${ir.instructions.length} 条指令, ${mem.length}B)`);
      return entry;
    })();

    this.loadingPromises.set("scr_" + scriptId, p);
    try {
      return await p;
    } finally {
      this.loadingPromises.delete("scr_" + scriptId);
    }
  }

  async loadResource(resId, slotOverride = 0xff) {
    const res = this.resolver.getResource(resId);
    if (!res || res.type === 0) return;
    const slot = slotOverride === 0xff ? res.default_slot : slotOverride;

    switch (res.type) {
      case 1: {
        const url = this.resolver.getImageUrl(res);
        await this.gfx.loadImageToSlot(24, slot, url, res.original_name);
        break;
      }
      case 2: {
        const url = this.resolver.getImageUrl(res);
        await this.gfx.loadImageToSlot(8, slot, url, res.original_name);
        break;
      }
      case 5: {
        await this.loadScript(resId);
        break;
      }
      case 12: {
        this.media.loadWav(slot, res, false);
        break;
      }
      case 13: {
        this.media.loadWav(slot, res, true);
        break;
      }
      case 14: {
        this.media.loadAvi(slot, res, false);
        break;
      }
      case 15: {
        this.media.loadAvi(slot, res, true);
        break;
      }
      default:
        this.log("warn", `忽略未处理资源类型 ${res.type} (ID=${resId} ${res.original_name})`);
    }
  }

  evalNum(task, op) {
    if (!op) return 0;
    if (op.type === "imm" || op.type === "addr") return op.value & 0xffff;
    if (op.type === "none") return 0xffff;
    if (op.type === "G") return this.G[op.index & 63] || 0;
    if (op.type === "L") return task.L[op.index & 31] || 0;
    if (op.type === "S") {
      const n = parseInt(this.S[op.index & 127] || "0", 10);
      return Number.isNaN(n) ? 0 : (n & 0xffff);
    }
    return 0;
  }

  evalStr(task, op) {
    if (!op) return "";
    if (op.type === "str") return op.value;
    if (op.type === "S") return this.S[op.index & 127] || "";
    if (op.type === "G") return String(this.G[op.index & 63] || 0);
    if (op.type === "L") return String(task.L[op.index & 31] || 0);
    if (op.type === "imm" || op.type === "addr") return String(op.value);
    return "";
  }

  writeVar(task, op, val) {
    if (!op || op.type === "none") return;
    if (op.type === "G") {
      this.G[op.index & 63] = (Number(val) || 0) & 0xffff;
    } else if (op.type === "L") {
      task.L[op.index & 31] = (Number(val) || 0) & 0xffff;
    } else if (op.type === "S") {
      this.S[op.index & 127] = String(val);
    }
  }

  compareOperands(task, a, b) {
    if (a.type === "S" && b.type === "S") {
      const sa = this.S[a.index & 127] || "";
      const sb = this.S[b.index & 127] || "";
      if (sa === sb) return 0;
      return sa > sb ? 1 : 2;
    }
    const va = this.evalNum(task, a);
    const vb = this.evalNum(task, b);
    if (va === vb) return 0;
    return va > vb ? 1 : 2;
  }

  async tick() {
    if (!this.running || this.paused || this.busyAsync || this.halted) return;
    this.tickCount++;

    const frameKey = this.pendingKey;
    const frameBtn = this.pendingMouseBtn;
    const frameWin = this.pendingMouseWin;
    const frameMX = this.pendingMouseX;
    const frameMY = this.pendingMouseY;
    this.pendingKey = 0;
    this.pendingMouseBtn = 0;

    let anyActive = false;

    for (let tid = 0; tid < 32; tid++) {
      const task = this.tasks[tid];
      if (!task.active) continue;
      anyActive = true;

      if ((frameKey !== 0 || frameBtn !== 0) && task.keyHookPc !== 0xffff) {
        task.pc = task.keyHookPc;
        task.state = 0;
        task.waitTicks = 0;
        task.keyHookPc = 0xffff;
      }

      if (task.state === 0) {
        await this._runTaskSteps(task);
      } else if (task.state === 1) {
        if (task.waitTicks > 0) task.waitTicks--;
        if (task.waitTicks <= 0) task.state = 0;
      } else if (task.state === 2) {
        this._tickWaitMark(task, frameKey, frameBtn);
      } else if (task.state === 3) {
        this._tickTextOut(task, frameKey, frameBtn);
      } else if (task.state === 4) {
        this._tickMenuWait(task, frameKey, frameBtn, frameWin, frameMX, frameMY);
      } else if (task.state === 5) {
        this._tickBtnWait(task, frameKey, frameBtn, frameWin, frameMX, frameMY);
      }
    }

    this.gfx.flushAll();

    if (!anyActive && this.running) {
      this.log("sys", "所有任务已结束 (END_ALL / TASK_END)。");
      this.halted = true;
      this.running = false;
    }
  }

  async stepSingle() {
    if (!this.running || this.busyAsync || this.halted) return;
    for (let tid = 0; tid < 32; tid++) {
      const task = this.tasks[tid];
      if (!task.active) continue;
      if (task.state === 0) {
        await this._execOne(task);
        break;
      }
    }
    this.gfx.flushAll();
  }

  async _runTaskSteps(task) {
    let steps = 0;
    const MAX_STEPS_PER_FRAME = 1500;
    while (task.active && task.state === 0 && steps < MAX_STEPS_PER_FRAME && !this.halted) {
      const yielded = await this._execOne(task);
      steps++;
      if (yielded) break;
    }
  }

  _tickWaitMark(task, key, btn) {
    const g = task.gfx;
    const advance = this.textSkip || key === 0x0d || key === 0x20 || btn === 1;
    if (advance) {
      if (g.waitMarkBuf > 0) {
        this.gfx.blit8to24(g.win24, g.waitMarkBuf, g.textX, g.textY, g.textX, g.textY, Math.max(16, g.waitMarkEndX - g.textX), Math.max(18, g.waitMarkEndY - g.textY), -1);
      } else {
        this.gfx.clearTextBox(g.win24, g.textX, g.textY, Math.max(18, g.waitMarkEndX - g.textX), Math.max(20, g.waitMarkEndY - g.textY));
      }
      task.state = 0;
      task.waitTicks = 0;
      return;
    }
    if ((task.waitTicks & 7) === 0) {
      const glyph = g.waitMarkChars[(task.waitTicks >> 3) & 1] || "▼";
      if (g.waitMarkBuf > 0) {
        this.gfx.blit8to24(g.win24, g.waitMarkBuf, g.textX, g.textY, g.textX, g.textY, Math.max(16, g.waitMarkEndX - g.textX), Math.max(18, g.waitMarkEndY - g.textY), -1);
      } else {
        this.gfx.clearTextBox(g.win24, g.textX, g.textY, Math.max(18, g.waitMarkEndX - g.textX), Math.max(20, g.waitMarkEndY - g.textY));
      }
      const m = this.gfx.drawText(g.win24, g.textX, g.textY, glyph);
      g.waitMarkEndX = m.endX;
      g.waitMarkEndY = m.endY;
    }
    task.waitTicks++;
  }

  _tickTextOut(task, key, btn) {
    const g = task.gfx;
    const instant = this.textSkip || g.textSpeed === 0 || (g.textWaitMode !== 0 && (key === 0x0d || btn === 1));

    if (!instant && g.textTick > 0) {
      g.textTick--;
      return;
    }

    const drawNextChar = () => {
      if (g.textIdx >= g.textQueue.length) {
        task.state = 0;
        return false;
      }
      const ch = g.textQueue[g.textIdx++];
      if (ch === "\r" || ch === "\n") {
        g.textX = g.boxX;
        g.textY += (this.gfx.win24[g.win24]?.fontSize || 16) + g.lineSpace;
        return true;
      }
      const m = this.gfx.measureText(g.win24, ch);
      if (g.autoWrap && g.boxW > 0 && g.textX + m.width > g.boxX + g.boxW) {
        g.textX = g.boxX;
        g.textY += m.height + g.lineSpace;
      }
      const res = this.gfx.drawText(g.win24, g.textX, g.textY, ch);
      g.textX = res.endX + g.charSpace;
      return true;
    };

    if (instant) {
      while (drawNextChar()) {}
      task.state = 0;
    } else {
      drawNextChar();
      g.textTick = Math.max(0, (g.textSpeed & 0x7f) - 1);
    }
  }

  _drawButtonState(task, btnId, state) {
    const item = task.btn.items[btnId];
    if (!item) return;
    let sx = item.offX, sy = item.offY;
    if (state === 0) { sx = item.onX; sy = item.onY; }
    else if (state === 1) { sx = item.offX; sy = item.offY; }
    else if (state === 2) { sx = item.hoverOffX; sy = item.hoverOffY; }
    else if (state === 3) { sx = item.hoverOnX; sy = item.hoverOnY; }
    this.gfx.blit8to24(task.gfx.win24, task.gfx.buf8, item.dstX, item.dstY, sx, sy, item.w, item.h, -1);
  }

  _tickBtnWait(task, key, btn, winId, mx, my) {
    const b = task.btn;
    const pt = this.gfx.mouseByWin.get(task.gfx.win24) || { x: mx, y: my };
    const cx = pt.x, cy = pt.y;

    let action = btn;
    if (key === 0x0d) action = 1;
    if (key === 0x1b) action = 2;

    if (action === 2) {
      this.writeVar(task, b.outIdOp, 0xff);
      this.writeVar(task, b.outMaskOp, b.checkedMask);
      task.state = 0;
      return;
    }

    let hit = 0xff;
    for (let i = 0; i < 16; i++) {
      if (((b.activeMask >> i) & 1) === 0) continue;
      const it = b.items[i];
      if (!it) continue;
      if (cx >= it.dstX && cx < it.dstX + it.w && cy >= it.dstY && cy < it.dstY + it.h) {
        hit = i;
        break;
      }
    }

    if (hit !== b.hoverId) {
      if ((b.flags & 0x0c) !== 0) {
        if (b.hoverId !== 0xff) {
          const isChecked = ((b.checkedMask >> b.hoverId) & 1) !== 0;
          this._drawButtonState(task, b.hoverId, isChecked ? 0 : 1);
        }
        if (hit !== 0xff) {
          const isChecked = ((b.checkedMask >> hit) & 1) !== 0;
          if (isChecked && (b.flags & 0x08)) this._drawButtonState(task, hit, 3);
          else if (!isChecked && (b.flags & 0x04)) this._drawButtonState(task, hit, 2);
        }
      }
      b.hoverId = hit;
    }

    if (action === 1 && b.hoverId !== 0xff) {
      const id = b.hoverId;
      const bit = 1 << id;
      if ((b.flags & 0x80) && (b.checkedMask & bit)) {
        if (b.flags & 0x01) {
          b.checkedMask &= ~bit;
          this._drawButtonState(task, id, 1);
        }
      } else if (b.flags & 0x02) {
        b.checkedMask |= bit;
        this._drawButtonState(task, id, 0);
      }
      this.writeVar(task, b.outIdOp, id);
      this.writeVar(task, b.outMaskOp, b.checkedMask);
      task.state = 0;
    }
  }

  _tickMenuWait(task, key, btn, winId, mx, my) {
    const m = task.menu;
    const pt = this.gfx.mouseByWin.get(task.gfx.win24) || { x: mx, y: my };
    const cx = pt.x, cy = pt.y;

    let action = btn;
    if (key === 0x0d) action = 1;
    if (key === 0x1b) action = 2;

    if (action === 2) {
      this.writeVar(task, m.outIdOp, 0xff);
      task.state = 0;
      return;
    }

    let hit = 0xff;
    for (let i = 0; i < 16; i++) {
      if (((m.activeMask >> i) & 1) === 0) continue;
      const it = m.items[i];
      if (!it) continue;
      if (cx >= it.x && cx < it.x2 && cy >= it.y && cy < it.y2) {
        hit = i;
        break;
      }
    }

    if (hit !== m.hoverId) {
      if (m.hoverId !== 0xff && m.items[m.hoverId]) {
        const old = m.items[m.hoverId];
        this.gfx.drawText(task.gfx.win24, old.x, old.y, old.text, m.normalFg, m.normalBg, true);
      }
      m.hoverId = hit;
      if (hit !== 0xff && m.items[hit]) {
        const cur = m.items[hit];
        this.gfx.drawText(task.gfx.win24, cur.x, cur.y, cur.text, m.hoverFg, m.hoverBg, true);
      }
    }

    if (action === 1 && m.hoverId !== 0xff) {
      const sel = m.items[m.hoverId];
      if (sel) {
        this.gfx.drawText(task.gfx.win24, sel.x, sel.y, sel.text, m.clickFg, m.clickBg, true);
      }
      this.writeVar(task, m.outIdOp, m.hoverId);
      task.state = 0;
    }
  }

  async _execOne(task) {
    const scr = this.scripts.get(task.scriptId);
    if (!scr) {
      this.log("err", `TASK[${task.id}] 剧本 ${task.scriptId} 未加载，任务终止`);
      task.active = false;
      return true;
    }

    const ins = scr.pcMap.get(task.pc);
    if (!ins) {
      this.log("err", `TASK[${task.id}] (${scr.name}) 在 PC=0x${task.pc.toString(16)} 未找到指令，任务暂停`);
      task.active = false;
      return true;
    }

    const nextPc = task.pc + ins.size;
    const op = parseInt(ins.opcode, 16);
    const a = ins.args;
    const g = task.gfx;

    if (this.recentTrace.length > 120) this.recentTrace.shift();
    this.recentTrace.push(`T${task.id} ${scr.name}@0x${task.pc.toString(16).padStart(4, "0")} ${ins.op}`);

    task.pc = nextPc;

    switch (op) {
      case 0x0000:
        for (const t of this.tasks) t.active = false;
        this.halted = true;
        return true;

      case 0x0001:
        task.active = false;
        return true;

      case 0x0002:
        task.state = 1;
        task.waitTicks = Math.max(1, this.evalNum(task, a[0]));
        return true;

      case 0x0003:
        this.frameSpeed = Math.max(4, this.evalNum(task, a[0]));
        return false;

      case 0x0004:
        return false;

      case 0x0005:
        return true;

      case 0x0010:
        task.pc = this.evalNum(task, a[0]);
        return false;

      case 0x0011: {
        const val = this.evalNum(task, a[0]);
        const base = this.evalNum(task, a[1]);
        const tbl = a[2].targets || [];
        if (val >= base && (val - base + 1) < tbl.length) {
          task.pc = tbl[val - base + 1];
        } else if (tbl.length > 0) {
          task.pc = tbl[0];
        }
        return false;
      }

      case 0x0012: {
        const prob = this.evalNum(task, a[0]);
        if (Math.floor(Math.random() * 100) < prob) task.pc = this.evalNum(task, a[1]);
        return false;
      }

      case 0x0020:
        task.callStack.push(nextPc);
        task.pc = this.evalNum(task, a[0]);
        return false;

      case 0x0021: {
        const val = this.evalNum(task, a[0]);
        const base = this.evalNum(task, a[1]);
        const retAddr = this.evalNum(task, a[2]);
        const cases = a[3].targets || [];
        if (val >= base && (val - base) < cases.length) {
          task.callStack.push(retAddr);
          task.pc = cases[val - base];
        } else {
          task.pc = retAddr;
        }
        return false;
      }

      case 0x0022: {
        const idx = this.evalNum(task, a[0]);
        const tblOfs = this.evalNum(task, a[1]);
        const addrPos = tblOfs + idx * 2;
        if (addrPos + 2 <= scr.mem.length) {
          const target = scr.dv.getUint16(addrPos, true);
          task.callStack.push(nextPc);
          task.pc = target;
        }
        return false;
      }

      case 0x002f:
        if (task.callStack.length > 0) {
          task.pc = task.callStack.pop();
        } else {
          task.active = false;
          return true;
        }
        return false;

      case 0x0030: {
        const cnt = this.evalNum(task, a[0]);
        task.loopStack.push({ pc: nextPc, count: Math.max(1, cnt) });
        return false;
      }

      case 0x0031: {
        if (task.loopStack.length > 0) {
          const top = task.loopStack[task.loopStack.length - 1];
          top.count--;
          if (top.count > 0) task.pc = top.pc;
          else task.loopStack.pop();
        }
        return false;
      }

      case 0x0040: {
        let slot = this.evalNum(task, a[0]) & 0xff;
        const scrArg = this.evalNum(task, a[1]) & 0xff;
        const startPc = this.evalNum(task, a[2]);
        if (slot === 0xff) {
          slot = this.tasks.findIndex((t) => !t.active);
          if (slot < 0) return false;
        }
        const targetScriptId = scrArg === 0xff ? task.scriptId : scrArg;
        this.busyAsync = true;
        try {
          await this.loadScript(targetScriptId);
        } finally {
          this.busyAsync = false;
        }
        const nt = createTask(slot);
        nt.active = true;
        nt.scriptId = targetScriptId;
        nt.pc = startPc;
        this.tasks[slot] = nt;
        this.log("sys", `TASK_SPAWN T${slot} <- script[${targetScriptId}] @ 0x${startPc.toString(16)}`);
        return false;
      }

      case 0x0041: {
        const slot = this.evalNum(task, a[0]) & 0xff;
        const scrArg = this.evalNum(task, a[1]) & 0xff;
        const targetPc = this.evalNum(task, a[2]);
        const target = this.tasks[slot];
        if (target && target.active) {
          if (scrArg !== 0xff) {
            this.busyAsync = true;
            try {
              await this.loadScript(scrArg);
            } finally {
              this.busyAsync = false;
            }
            target.scriptId = scrArg;
          }
          target.pc = targetPc;
          target.state = 0;
        }
        return false;
      }

      case 0x0042: {
        const slot = this.evalNum(task, a[0]) & 0xff;
        const stillRunning = slot === 0xff
          ? this.tasks.some((t) => t.active && t.id !== task.id)
          : !!(this.tasks[slot] && this.tasks[slot].active);
        if (stillRunning) {
          task.pc = ins.pc;
          return true;
        }
        return false;
      }

      case 0x0043: {
        const slot = this.evalNum(task, a[0]) & 0xff;
        if (this.tasks[slot]) this.tasks[slot].active = false;
        return false;
      }

      case 0x0050: {
        const targetScriptId = this.evalNum(task, a[0]) & 0xff;
        const startPc = this.evalNum(task, a[1]);
        this.busyAsync = true;
        try {
          await this.loadScript(targetScriptId);
        } finally {
          this.busyAsync = false;
        }
        task.scriptId = targetScriptId;
        task.pc = startPc;
        task.callStack = [];
        task.loopStack = [];
        this.log("sys", `T${task.id} SCRIPT_EXEC -> script[${targetScriptId}] @ 0x${startPc.toString(16)}`);
        return false;
      }

      case 0x0080:
        if (this.compareOperands(task, a[0], a[1]) === 0) task.pc = this.evalNum(task, a[2]);
        return false;
      case 0x0081:
        if (this.compareOperands(task, a[0], a[1]) !== 0) task.pc = this.evalNum(task, a[2]);
        return false;
      case 0x0082:
        if (this.compareOperands(task, a[0], a[1]) === 1) task.pc = this.evalNum(task, a[2]);
        return false;
      case 0x0083:
        if (this.compareOperands(task, a[0], a[1]) === 2) task.pc = this.evalNum(task, a[2]);
        return false;

      case 0x0100:
        if (a[0].type === "S") this.writeVar(task, a[0], this.evalStr(task, a[1]));
        else this.writeVar(task, a[0], this.evalNum(task, a[1]));
        return false;

      case 0x0101:
        if (a[0].type === "S") {
          this.writeVar(task, a[0], this.evalStr(task, a[0]) + this.evalStr(task, a[1]));
        } else {
          this.writeVar(task, a[0], Math.min(0xfeff, this.evalNum(task, a[0]) + this.evalNum(task, a[1])));
        }
        return false;

      case 0x0102:
        this.writeVar(task, a[0], Math.max(0, this.evalNum(task, a[0]) - this.evalNum(task, a[1])));
        return false;
      case 0x0103:
        this.writeVar(task, a[0], Math.min(0xfeff, this.evalNum(task, a[0]) * this.evalNum(task, a[1])));
        return false;
      case 0x0104: {
        const b = this.evalNum(task, a[1]);
        this.writeVar(task, a[0], b === 0 ? 0 : Math.floor(this.evalNum(task, a[0]) / b));
        return false;
      }
      case 0x0105: {
        const b = this.evalNum(task, a[1]);
        this.writeVar(task, a[0], b === 0 ? 0 : (this.evalNum(task, a[0]) % b));
        return false;
      }
      case 0x0110: {
        const mx = this.evalNum(task, a[1]);
        this.writeVar(task, a[0], mx > 0 ? Math.floor(Math.random() * mx) : 0);
        return false;
      }
      case 0x0111:
        this.writeVar(task, a[0], 100);
        return false;

      case 0x0120:
        this.writeVar(task, a[0], a[1].value);
        return false;
      case 0x0121:
        if (a[0].type === "S") this.writeVar(task, a[0], this.evalStr(task, a[0]) + a[1].value);
        else this.writeVar(task, a[0], Math.min(0xfeff, this.evalNum(task, a[0]) + (parseInt(a[1].value, 10) || 0)));
        return false;
      case 0x0122: {
        const s = this.evalStr(task, a[0]);
        const pos = this.evalNum(task, a[1]);
        const len = this.evalNum(task, a[2]);
        this.writeVar(task, a[0], s.slice(pos, pos + len));
        return false;
      }
      case 0x0123: {
        const sv = this.evalStr(task, a[1]);
        const lit = a[2].value;
        this.writeVar(task, a[0], sv === lit ? 0 : (sv > lit ? 1 : 2));
        return false;
      }
      case 0x0124:
        this.writeVar(task, a[0], this.evalStr(task, a[1]).length);
        return false;

      case 0x0140:
        this.writeVar(task, a[0], (this.evalNum(task, a[0]) | (1 << (this.evalNum(task, a[1]) & 15))) & 0x7fff);
        return false;
      case 0x0141:
        this.writeVar(task, a[0], (this.evalNum(task, a[0]) & ~(1 << (this.evalNum(task, a[1]) & 15))) & 0x7fff);
        return false;
      case 0x0142:
        this.writeVar(task, a[0], (this.evalNum(task, a[0]) >> (this.evalNum(task, a[1]) & 15)) & 0x7fff);
        return false;
      case 0x0143:
        this.writeVar(task, a[0], (this.evalNum(task, a[0]) << (this.evalNum(task, a[1]) & 15)) & 0x7fff);
        return false;
      case 0x0144:
        this.writeVar(task, a[0], (this.evalNum(task, a[0]) & this.evalNum(task, a[1])) & 0x7fff);
        return false;
      case 0x0145:
        this.writeVar(task, a[0], (this.evalNum(task, a[0]) | this.evalNum(task, a[1])) & 0x7fff);
        return false;
      case 0x0146:
        this.writeVar(task, a[0], (this.evalNum(task, a[0]) ^ this.evalNum(task, a[1])) & 0x7fff);
        return false;

      case 0x0160: {
        const base = this.evalNum(task, a[0]);
        const idx = this.evalNum(task, a[2]);
        const pos = base + idx * 2;
        const val = pos + 2 <= scr.mem.length ? scr.dv.getUint16(pos, true) : 0;
        this.writeVar(task, a[1], val);
        return false;
      }
      case 0x0161: {
        const base = this.evalNum(task, a[0]);
        const val = this.evalNum(task, a[1]);
        const idx = this.evalNum(task, a[2]);
        const pos = base + idx * 2;
        if (pos + 2 <= scr.mem.length) scr.dv.setUint16(pos, val, true);
        return false;
      }
      case 0x0162: {
        const sid = this.evalNum(task, a[0]);
        const ofs = this.evalNum(task, a[1]);
        const tgt = this.scripts.get(sid);
        if (tgt && ofs + 2 <= tgt.mem.length) {
          this.writeVar(task, a[2], tgt.dv.getUint16(ofs, true));
        }
        return false;
      }
      case 0x0163: {
        const sid = this.evalNum(task, a[0]);
        const ofs = this.evalNum(task, a[1]);
        const tgt = this.scripts.get(sid);
        if (tgt && ofs + 2 <= tgt.mem.length) {
          tgt.dv.setUint16(ofs, this.evalNum(task, a[2]), true);
        }
        return false;
      }

      case 0x0200: {
        const text = this.evalStr(task, a[0]);
        g.textQueue = text;
        g.textIdx = 0;
        g.textTick = 0;
        if (g.textSpeed === 0 || this.textSkip) {
          this._tickTextOut(task, 0, 0);
          return false;
        }
        task.state = 3;
        return true;
      }
      case 0x0201:
        g.textX = this.evalNum(task, a[0]);
        g.textY = this.evalNum(task, a[1]);
        return false;
      case 0x0202: {
        const dir = this.evalNum(task, a[0]);
        const d = this.evalNum(task, a[1]);
        if (dir === 0) g.textY = Math.max(0, g.textY - d);
        else if (dir === 1) g.textY += d;
        else if (dir === 2) g.textX = Math.max(0, g.textX - d);
        else if (dir === 3) g.textX += d;
        return false;
      }
      case 0x0203:
        g.textX = g.boxX;
        g.textY += (this.gfx.win24[g.win24]?.fontSize || 16) + g.lineSpace;
        return false;
      case 0x0204:
        return false;
      case 0x0205:
        this.gfx.setTextColors(
          g.win24,
          [this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2])],
          [this.evalNum(task, a[3]), this.evalNum(task, a[4]), this.evalNum(task, a[5])],
          this.evalNum(task, a[6])
        );
        return false;
      case 0x0207:
        this.gfx.setTextFont(
          g.win24,
          this.evalNum(task, a[1]) || this.evalNum(task, a[0]),
          this.evalNum(task, a[2]),
          this.evalNum(task, a[3])
        );
        return false;
      case 0x0208:
        g.textSpeed = this.evalNum(task, a[0]) & 0xff;
        return false;
      case 0x0209:
        g.textWaitMode = this.evalNum(task, a[0]) & 0xff;
        return false;
      case 0x020a: {
        g.waitMarkBuf = this.evalNum(task, a[0]) & 0xff;
        const s = a[1].value || "▼▽";
        g.waitMarkChars = [s[0] || "▼", s[1] || s[0] || "▽"];
        g.waitMarkEndX = g.textX + 16;
        g.waitMarkEndY = g.textY + 18;
        task.waitTicks = 0;
        task.state = 2;
        return true;
      }
      case 0x0210:
        g.boxX = this.evalNum(task, a[0]);
        g.boxY = this.evalNum(task, a[1]);
        g.boxW = this.evalNum(task, a[2]);
        g.boxH = this.evalNum(task, a[3]);
        g.textX = g.boxX;
        g.textY = g.boxY;
        return false;
      case 0x0211:
        g.textX = g.boxX;
        g.textY = g.boxY;
        return false;
      case 0x0212:
        this.gfx.clearTextBox(g.win24, g.boxX, g.boxY, g.boxW, g.boxH);
        g.textX = g.boxX;
        g.textY = g.boxY;
        return false;
      case 0x0213:
        g.charSpace = this.evalNum(task, a[0]) & 0xff;
        g.lineSpace = this.evalNum(task, a[1]) & 0xff;
        return false;
      case 0x0216:
        g.autoWrap = this.evalNum(task, a[0]) !== 0;
        return false;

      case 0x0300:
        g.planeMode = this.evalNum(task, a[0]) & 0xff;
        return false;
      case 0x0301: {
        const depth = this.evalNum(task, a[0]);
        const slot = this.evalNum(task, a[1]) & 0xff;
        if (depth === 8) g.buf8 = slot;
        else if (depth === 24 || depth === 0x18) g.win24 = slot;
        return false;
      }
      case 0x0302: {
        const [w, h] = this.gfx.getSize(g.planeMode, g.planeMode === 8 ? g.buf8 : g.win24);
        this.writeVar(task, a[0], w);
        this.writeVar(task, a[1], h);
        return false;
      }
      case 0x0303:
      case 0x0304:
      case 0x0307:
        return false;
      case 0x0305:
        this.gfx.allocBuffer(this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]));
        return false;
      case 0x0306:
        this.gfx.freeBuffer(this.evalNum(task, a[0]), this.evalNum(task, a[1]));
        return false;
      case 0x0310:
        g.color8 = this.evalNum(task, a[0]) & 0xff;
        return false;
      case 0x0311: {
        const r = this.evalNum(task, a[0]) & 0xff;
        const gr = this.evalNum(task, a[1]) & 0xff;
        const b = this.evalNum(task, a[2]) & 0xff;
        g.color24 = r | (gr << 8) | (b << 16);
        return false;
      }
      case 0x0312:
        this.gfx.setPixel(g.planeMode, g.planeMode === 8 ? g.buf8 : g.win24, this.evalNum(task, a[0]), this.evalNum(task, a[1]), g.color8, g.color24);
        return false;
      case 0x0315:
        this.gfx.clearPlane(g.planeMode, g.planeMode === 8 ? g.buf8 : g.win24, g.color8, g.color24);
        return false;
      case 0x0316:
        this.gfx.drawLine(g.planeMode, g.planeMode === 8 ? g.buf8 : g.win24, this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), g.color8, g.color24);
        return false;
      case 0x0317:
        this.gfx.drawRect(g.planeMode, g.planeMode === 8 ? g.buf8 : g.win24, 0, this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), g.color8, g.color24);
        return false;
      case 0x0318:
        this.gfx.drawRect(g.planeMode, g.planeMode === 8 ? g.buf8 : g.win24, 1, this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), g.color8, g.color24);
        return false;
      case 0x0319: {
        const pat = ((this.evalNum(task, a[4]) & 0xff) << 8) | (this.evalNum(task, a[5]) & 0xff);
        this.gfx.drawRect(g.planeMode, g.planeMode === 8 ? g.buf8 : g.win24, 2, this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), g.color8, g.color24, pat);
        return false;
      }
      case 0x0320:
        this.gfx.blit8to24(g.win24, g.buf8, this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), this.evalNum(task, a[4]), this.evalNum(task, a[5]), -1);
        return false;
      case 0x0322:
        this.gfx.blit8to24(g.win24, g.buf8, 0, 0, 0, 0, 0, 0, -1);
        return false;
      case 0x0323:
        this.gfx.tile8to24(g.win24, g.buf8);
        return false;
      case 0x0324:
        this.gfx.blit8to24(g.win24, g.buf8, 0, 0, 0, 0, 0, 0, this.evalNum(task, a[0]) & 0xff);
        return false;
      case 0x0325:
        this.gfx.copy8to8(this.evalNum(task, a[0]) & 0xff, this.evalNum(task, a[1]) & 0xff, this.evalNum(task, a[2]));
        return false;
      case 0x0328:
        this.gfx.saveRect(this.evalNum(task, a[0]) & 31, g.win24, this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), this.evalNum(task, a[4]));
        return false;
      case 0x0329:
        this.gfx.restoreRect(this.evalNum(task, a[0]) & 31);
        return false;
      case 0x032a:
        this.gfx.freeRect(this.evalNum(task, a[0]) & 31);
        return false;
      case 0x032b:
        this.gfx.freeAllRects();
        return false;
      case 0x032c:
        this.gfx.restoreRect(this.evalNum(task, a[0]) & 31, this.evalNum(task, a[1]), this.evalNum(task, a[2]));
        return false;
      case 0x0330:
        this.gfx.transitionA(g.win24, g.buf8, this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), this.evalNum(task, a[4]), this.evalNum(task, a[5]), this.evalNum(task, a[6]), this.evalNum(task, a[7]));
        return false;
      case 0x0331:
        this.gfx.transitionB(g.win24, this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), this.evalNum(task, a[4]), this.evalNum(task, a[5]), this.evalNum(task, a[6]), this.evalNum(task, a[7]), this.evalNum(task, a[8]));
        return false;

      case 0x0400:
        task.btn.flags = this.evalNum(task, a[0]) & 0xff;
        task.btn.activeMask = 0;
        task.btn.checkedMask = 0;
        task.btn.hoverId = 0xff;
        task.btn.items.fill(null);
        return true;

      case 0x0401: {
        const id = this.evalNum(task, a[0]) & 0x0f;
        const item = {
          dstX: this.evalNum(task, a[1]),
          dstY: this.evalNum(task, a[2]),
          offX: this.evalNum(task, a[3]),
          offY: this.evalNum(task, a[4]),
          hoverOffX: this.evalNum(task, a[5]),
          hoverOffY: this.evalNum(task, a[6]),
          onX: this.evalNum(task, a[7]),
          onY: this.evalNum(task, a[8]),
          hoverOnX: this.evalNum(task, a[9]),
          hoverOnY: this.evalNum(task, a[10]),
          w: this.evalNum(task, a[11]),
          h: this.evalNum(task, a[12]),
        };
        task.btn.items[id] = item;
        task.btn.activeMask |= (1 << id);
        const checked = ((task.btn.checkedMask >> id) & 1) !== 0;
        if (checked && (task.btn.flags & 0x02)) this._drawButtonState(task, id, 0);
        else if (!checked && (task.btn.flags & 0x01)) this._drawButtonState(task, id, 1);
        return false;
      }

      case 0x0402:
        task.btn.checkedMask = this.evalNum(task, a[0]);
        return false;

      case 0x040f:
        task.btn.outIdOp = a[0];
        task.btn.outMaskOp = a[1];
        task.btn.hoverId = 0xff;
        task.state = 5;
        return true;

      case 0x0480:
        task.menu.activeMask = 0;
        task.menu.hoverId = 0xff;
        task.menu.maxX = 0;
        task.menu.maxY = 0;
        task.menu.items.fill(null);
        return false;

      case 0x0481:
      case 0x0482: {
        const id = this.evalNum(task, a[0]) & 0x0f;
        const x = op === 0x0481 ? this.evalNum(task, a[1]) : g.textX;
        const y = op === 0x0481 ? this.evalNum(task, a[2]) : g.textY;
        const text = this.evalStr(task, op === 0x0481 ? a[3] : a[1]);
        const r = this.gfx.drawText(g.win24, x, y, text, task.menu.normalFg, task.menu.normalBg, true);
        task.menu.items[id] = { x, y, x2: r.endX, y2: r.endY, text };
        task.menu.activeMask |= (1 << id);
        if (r.endX > task.menu.maxX) task.menu.maxX = r.endX;
        if (r.endY > task.menu.maxY) task.menu.maxY = r.endY;
        if (op === 0x0482) {
          g.textX = g.boxX;
          g.textY = r.endY + g.lineSpace;
        }
        return false;
      }

      case 0x0483:
        this.writeVar(task, a[0], task.menu.maxX);
        this.writeVar(task, a[1], task.menu.maxY);
        return false;

      case 0x0484:
        task.menu.normalFg = [this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2])];
        task.menu.normalBg = [this.evalNum(task, a[3]), this.evalNum(task, a[4]), this.evalNum(task, a[5])];
        return false;
      case 0x0485:
        task.menu.hoverFg = [this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2])];
        task.menu.hoverBg = [this.evalNum(task, a[3]), this.evalNum(task, a[4]), this.evalNum(task, a[5])];
        return false;
      case 0x0486:
        task.menu.clickFg = [this.evalNum(task, a[0]), this.evalNum(task, a[1]), this.evalNum(task, a[2])];
        task.menu.clickBg = [this.evalNum(task, a[3]), this.evalNum(task, a[4]), this.evalNum(task, a[5])];
        return false;
      case 0x048f:
        task.menu.outIdOp = a[0];
        task.menu.hoverId = 0xff;
        task.state = 4;
        return true;

      case 0x0500:
      case 0x0501:
        this.gfx.setWindowTitle(g.win24, this.evalStr(task, a[0]));
        return false;
      case 0x0502:
        this.gfx.createWindow(0, this.evalNum(task, a[0]));
        return false;
      case 0x0503:
        this.gfx.createWindow(this.evalNum(task, a[0]) & 0x0f, this.evalNum(task, a[1]));
        return false;
      case 0x0504:
        this.gfx.openWindow(this.evalNum(task, a[0]) & 0x0f);
        return false;
      case 0x0505:
        this.gfx.destroyWindow(this.evalNum(task, a[0]) & 0xff);
        return false;
      case 0x0506:
        this.gfx.showWindow(this.evalNum(task, a[0]) & 0x0f, this.evalNum(task, a[1]));
        return false;
      case 0x0507:
        this.gfx.setWindowSize(this.evalNum(task, a[0]) & 0x0f, this.evalNum(task, a[1]), this.evalNum(task, a[2]));
        return false;
      case 0x0508:
        this.gfx.setWindowPos(this.evalNum(task, a[0]) & 0x0f, this.evalNum(task, a[1]), this.evalNum(task, a[2]));
        return false;
      case 0x0509:
      case 0x050a:
      case 0x050b:
        return false;
      case 0x050c:
        this.writeVar(task, a[0], this.gfx.desktopW);
        this.writeVar(task, a[1], this.gfx.desktopH);
        return false;
      case 0x050d:
        this.gfx.activateWindow(this.evalNum(task, a[0]) & 0x0f);
        return false;

      case 0x0580:
      case 0x0581:
        this.msgBoxTitle = this.evalStr(task, a[0]);
        return false;
      case 0x0582:
        this.msgBoxText = a[0].value;
        return false;
      case 0x0583:
        this.msgBoxText = (this.msgBoxText ? this.msgBoxText + "\n" : "") + this.evalStr(task, a[0]);
        return false;
      case 0x0584: {
        const title = this.msgBoxTitle;
        const body = this.msgBoxText;
        this.msgBoxText = "";
        if (this.ui.showModal) {
          task.state = 6;
          this.ui.showModal("msgbox", { title, body, btnType: this.evalNum(task, a[1]) }).then((resIdx) => {
            this.writeVar(task, a[0], resIdx);
            task.state = 0;
          });
          return true;
        }
        this.writeVar(task, a[0], 0);
        return false;
      }
      case 0x0590:
        this.aboutInfo = [this.evalStr(task, a[0]), this.evalStr(task, a[1]), this.evalStr(task, a[2])];
        return false;
      case 0x05a0:
      case 0x05b0:
      case 0x05b3:
        return false;
      case 0x05b1:
        this.writeVar(task, a[0], this.sysMenuEvent);
        this.sysMenuEvent = 0;
        return false;
      case 0x05b2:
        this.writeVar(task, a[0], this.sysMenuState);
        return false;

      case 0x0600:
        task.keyHookPc = this.evalNum(task, a[0]);
        return false;
      case 0x0601:
        task.keyHookPc = 0xffff;
        return false;
      case 0x0602:
        this.writeVar(task, a[0], this.pendingKey);
        return false;
      case 0x0603: {
        if (this.ui.showModal) {
          task.state = 6;
          this.ui.showModal("input", {
            title: this.evalStr(task, a[1]),
            prompt: this.evalStr(task, a[2]),
            initial: this.evalStr(task, a[0]),
          }).then((val) => {
            if (val !== null) this.writeVar(task, a[0], val);
            task.state = 0;
          });
          return true;
        }
        return false;
      }
      case 0x0604: {
        const pt = this.gfx.mouseByWin.get(g.win24) || this.gfx.lastMouse;
        this.writeVar(task, a[0], pt.x);
        this.writeVar(task, a[1], pt.y);
        return false;
      }
      case 0x0610:
        this.writeVar(task, a[0], 0);
        return true;

      case 0x0700: {
        const resId = this.evalNum(task, a[0]);
        this.busyAsync = true;
        try {
          await this.loadResource(resId, 0xff);
        } catch (err) {
          this.log("err", err.message);
        } finally {
          this.busyAsync = false;
        }
        return false;
      }
      case 0x0701:
        this.saveState("slot_" + this.evalNum(task, a[0]));
        return false;
      case 0x0702: {
        const resId = this.evalNum(task, a[0]);
        const startPc = this.evalNum(task, a[1]);
        this.busyAsync = true;
        try {
          await this.loadResource(resId, 0xff);
        } finally {
          this.busyAsync = false;
        }
        const res = this.resolver.getResource(resId);
        if (res && res.type === 5) {
          task.scriptId = resId;
          task.pc = startPc;
          task.state = 0;
          task.callStack = [];
          task.loopStack = [];
          task.keyHookPc = 0xffff;
        }
        return true;
      }
      case 0x0704:
        return false;
      case 0x0710:
      case 0x0711: {
        const slot = this.evalNum(task, a[1]);
        const ok = op === 0x0710 ? this.saveState("file_" + slot) : this.loadState("file_" + slot);
        this.writeVar(task, a[0], ok ? 0 : 1);
        return false;
      }
      case 0x0720: {
        const resId = this.evalNum(task, a[0]);
        const slot = this.evalNum(task, a[1]) & 0xff;
        this.busyAsync = true;
        try {
          await this.loadResource(resId, slot);
        } catch (err) {
          this.log("err", err.message);
        } finally {
          this.busyAsync = false;
        }
        return false;
      }

      case 0x0800:
      case 0x0801:
        return false;
      case 0x0810:
        this.media.playWav(this.evalNum(task, a[0]) & 0xff);
        return false;
      case 0x0811:
        this.media.stopWav();
        return false;
      case 0x0820:
        this.media.playCd(this.evalNum(task, a[0]) & 0xff);
        return false;
      case 0x0821:
        this.media.stopCd();
        return false;
      case 0x0822:
        this.media.setCdTrack(this.evalNum(task, a[0]) & 0xff, this.evalNum(task, a[1]) & 0xff, this.evalNum(task, a[2]) & 0xff, this.evalNum(task, a[3]));
        return false;
      case 0x0830:
        this.media.playAvi(this.evalNum(task, a[0]) & 0xff);
        return false;
      case 0x0831:
        this.media.stopAvi(this.evalNum(task, a[0]) & 0xff);
        return false;
      case 0x0832:
        this.media.pauseAvi();
        return false;
      case 0x0833:
        this.media.setAviRect(this.evalNum(task, a[0]) & 0xff, this.evalNum(task, a[1]), this.evalNum(task, a[2]), this.evalNum(task, a[3]), this.evalNum(task, a[4]));
        return false;
      case 0x0834:
        this.media.setAviWin(this.evalNum(task, a[0]) & 0xff, this.evalNum(task, a[1]) & 0x0f);
        return false;
      case 0x0870:
        this.writeVar(task, a[0], this.media.getStatusMask());
        return false;
      case 0x0871:
        this.writeVar(task, a[1], this.media.isAviPlaying(this.evalNum(task, a[0]) & 0xff));
        return false;
      case 0x0880:
        return false;

      default:
        this.log("warn", `未实现指令 ${ins.opcode} (${ins.op}) @ T${task.id}:0x${ins.pc.toString(16)}`);
        return false;
    }
  }

  saveState(key) {
    try {
      const payload = {
        G: Array.from(this.G),
        S: this.S.slice(0, 32),
        savedAt: new Date().toISOString(),
      };
      localStorage.setItem(SAVE_STORAGE_PREFIX + key, JSON.stringify(payload));
      this.log("sys", `已保存游戏变量快照 -> ${key}`);
      return true;
    } catch (e) {
      this.log("err", `保存失败: ${e.message}`);
      return false;
    }
  }

  loadState(key) {
    try {
      const raw = localStorage.getItem(SAVE_STORAGE_PREFIX + key);
      if (!raw) return false;
      const payload = JSON.parse(raw);
      if (Array.isArray(payload.G)) {
        for (let i = 0; i < Math.min(64, payload.G.length); i++) this.G[i] = payload.G[i];
      }
      if (Array.isArray(payload.S)) {
        for (let i = 0; i < Math.min(128, payload.S.length); i++) this.S[i] = payload.S[i];
      }
      this.log("sys", `已读取游戏变量快照 <- ${key}`);
      return true;
    } catch (e) {
      this.log("err", `读取存档失败: ${e.message}`);
      return false;
    }
  }
}
