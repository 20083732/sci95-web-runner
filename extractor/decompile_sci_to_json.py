# -*- coding: utf-8 -*-
from __future__ import print_function
import codecs
import json
import os
import sys


def read_u16(buf, pos):
    return buf[pos] | (buf[pos + 1] << 8)


def decode_operand(w):
    if w == 0xFFFF:
        return {"type": "none", "raw": w}
    if w < 0xFF00:
        return {"type": "imm", "value": w}
    lo = w & 0xFF
    if lo & 0x80:
        return {"type": "S", "index": lo & 0x7F, "raw": w}
    if lo & 0x40:
        return {"type": "L", "index": lo & 0x3F, "raw": w}
    return {"type": "G", "index": lo & 0x3F, "raw": w}


def fmt_op(op):
    t = op["type"]
    if t == "none":
        return "NONE"
    if t == "imm":
        return str(op["value"])
    if t == "addr":
        return "L_%04X" % op["value"]
    if t == "str":
        return json.dumps(op["value"], ensure_ascii=False)
    return "%s[%d]" % (t, op["index"])


def read_sjis_cstr(buf, pos):
    end = pos
    n = len(buf)
    while end < n and buf[end] != 0x00:
        end += 1
    raw = bytes(buf[pos:end])
    try:
        text = raw.decode("cp932")
    except Exception:
        text = raw.decode("cp932", "replace")
    return text, (end + 1 if end < n else end)


def read_sjis_2chars(buf, pos):
    """0x020A 专用：精确复现 0x402248 逻辑，读取固定 2 个 Shift-JIS 字符（无 NUL 结尾）"""
    n = len(buf)
    cur = pos
    chars = []
    for _ in range(2):
        if cur >= n:
            break
        b = buf[cur]
        if ((0x81 <= b <= 0x9F) or (0xE0 <= b <= 0xEF)) and (cur + 1 < n):
            raw = bytes(buf[cur : cur + 2])
            cur += 2
        else:
            raw = bytes(buf[cur : cur + 1])
            cur += 1
        try:
            chars.append(raw.decode("cp932"))
        except Exception:
            chars.append(raw.decode("cp932", "replace"))
    return u"".join(chars), cur


OPCODE_TABLE = {
    # Group 0: Control Flow & Multitasking
    0x0000: ("END_ALL", "", True),
    0x0001: ("TASK_END", "", True),
    0x0002: ("WAIT", "w", True),
    0x0003: ("SET_SPEED", "w", False),
    0x0004: ("CHECK_VER", "w", False),
    0x0005: ("YIELD", "", True),
    0x0010: ("JMP", "a", False),
    0x0011: ("SWITCH_JMP", "swjmp", False),
    0x0012: ("JMP_RAND", "wa", False),
    0x0020: ("CALL", "a", False),
    0x0021: ("SWITCH_CALL", "swcall", False),
    0x0022: ("CALL_TABLE", "ww", False),
    0x002F: ("RET", "", False),
    0x0030: ("LOOP_BEGIN", "w", False),
    0x0031: ("LOOP_END", "", False),
    0x0040: ("TASK_SPAWN", "www", False),
    0x0041: ("TASK_JUMP", "www", False),
    0x0042: ("TASK_WAIT", "w", True),
    0x0043: ("TASK_KILL", "w", False),
    0x0050: ("SCRIPT_EXEC", "ww", False),
    0x0080: ("JEQ", "wwa", False),
    0x0081: ("JNE", "wwa", False),
    0x0082: ("JGT", "wwa", False),
    0x0083: ("JLT", "wwa", False),

    # Group 1: Variables, Math, Bitwise & Strings
    0x0100: ("MOV", "ww", False),
    0x0101: ("ADD", "ww", False),
    0x0102: ("SUB_SAT0", "ww", False),
    0x0103: ("MUL", "ww", False),
    0x0104: ("DIV", "ww", False),
    0x0105: ("MOD", "ww", False),
    0x0110: ("RAND", "ww", False),
    0x0111: ("VAR_GET", "w", False),
    0x0120: ("STR_SET_LIT", "ws", False),
    0x0121: ("STR_CAT_LIT", "ws", False),
    0x0122: ("STR_SUB", "www", False),
    0x0123: ("STR_CMP_LIT", "wws", False),
    0x0124: ("STR_LEN", "ww", False),
    0x0140: ("BIT_SET", "ww", False),
    0x0141: ("BIT_CLR", "ww", False),
    0x0142: ("SHR", "ww", False),
    0x0143: ("SHL", "ww", False),
    0x0144: ("AND", "ww", False),
    0x0145: ("OR", "ww", False),
    0x0146: ("XOR", "ww", False),
    0x0160: ("ARR_GET", "www", False),
    0x0161: ("ARR_SET", "www", False),
    0x0162: ("MEM_READ", "www", False),
    0x0163: ("MEM_WRITE", "www", False),

    # Group 2: Text & Message Window
    0x0200: ("TEXT_OUT", "text0", True),
    0x0201: ("TEXT_POS", "ww", False),
    0x0202: ("TEXT_MOVE", "ww", False),
    0x0203: ("TEXT_CR", "", False),
    0x0204: ("TEXT_COLOR_IDX", "www", False),
    0x0205: ("TEXT_COLOR_RGB", "wwwwwww", False),
    0x0207: ("TEXT_FONT", "wwwwww", False),
    0x0208: ("TEXT_SPEED", "w", False),
    0x0209: ("TEXT_WAIT_MODE", "w", False),
    0x020A: ("TEXT_WAIT_MARK", "waitmark", True),
    0x0210: ("TEXT_BOX_RECT", "wwww", False),
    0x0211: ("TEXT_BOX_RESET", "", False),
    0x0212: ("TEXT_BOX_CLEAR", "", False),
    0x0213: ("TEXT_SHADOW", "ww", False),
    0x0216: ("TEXT_ATTR", "w", False),

    # Group 3: Graphics, Buffers, Coordinates & Transitions
    0x0300: ("GFX_SET_BUF", "w", False),
    0x0301: ("GFX_SET_COLOR", "ww", False),
    0x0302: ("GFX_GET_SIZE", "ww", False),
    0x0303: ("GFX_SET_VIEWPORT", "wwww", False),
    0x0304: ("GFX_RESET_VIEWPORT", "", False),
    0x0305: ("GFX_FILL_RECT", "wwww", False),
    0x0306: ("GFX_SET_PIXEL", "ww", False),
    0x0307: ("GFX_DRAW_BOX", "wwww", False),
    0x0310: ("GFX_SET_TRANSP", "w", False),
    0x0311: ("GFX_SET_KEY_RGB", "www", False),
    0x0312: ("GFX_ALLOC_BUF", "ww", False),
    0x0315: ("GFX_CLEAR_BUF", "", False),
    0x0316: ("GFX_RECT_OP", "wwww", False),
    0x0317: ("GFX_BLIT_M0", "wwww", False),
    0x0318: ("GFX_BLIT_M1", "wwww", False),
    0x0319: ("GFX_BLIT_M2", "wwwwww", False),
    0x0320: ("GFX_BLIT_EX", "wwwwww", False),
    0x0322: ("GFX_COPY_ALL", "", False),
    0x0323: ("GFX_PRESENT", "", False),
    0x0324: ("GFX_COPY_PARAM", "w", False),
    0x0325: ("GFX_FX_PARAM", "www", False),
    0x0328: ("GFX_SAVE_RECT", "wwwww", False),
    0x0329: ("GFX_RESTORE_RECT", "w", False),
    0x032A: ("GFX_FREE_RECT", "w", False),
    0x032B: ("GFX_FREE_ALL_RECTS", "", False),
    0x032C: ("GFX_RESTORE_POS", "www", False),
    0x0330: ("GFX_TRANSITION_A", "wwwwwwww", False),
    0x0331: ("GFX_TRANSITION_B", "wwwwwwwww", False),

    # Group 4: Sprite Buttons & Menus
    0x0400: ("BTN_INIT", "btn00", True),
    0x0401: ("BTN_REGISTER", "wwwwwwwwwwwww", False),
    0x0402: ("BTN_SET_PARAM", "w", False),
    0x040F: ("BTN_WAIT", "btn0f", True),
    0x0480: ("MENU_INIT", "", False),
    0x0481: ("MENU_ADD", "wwww", False),
    0x0482: ("MENU_ADD_AUTO", "www", False),
    0x0483: ("MENU_GET_SIZE", "ww", False),
    0x0484: ("MENU_COLOR_NORMAL", "wwwwww", False),
    0x0485: ("MENU_COLOR_HOVER", "wwwwww", False),
    0x0486: ("MENU_COLOR_DISABLED", "wwwwww", False),
    0x048F: ("MENU_WAIT", "w", True),

    # Group 5: Win32 Windows, Dialogs & System Menu
    0x0500: ("WIN_TITLE_LIT", "s", False),
    0x0501: ("WIN_TITLE_VAR", "w", False),
    0x0502: ("WIN_CREATE", "wwww", False),
    0x0503: ("WIN_CREATE_SIMPLE", "ww", False),
    0x0504: ("WIN_SHOW_HIDE", "w", False),
    0x0505: ("WIN_CLOSE", "w", False),
    0x0506: ("WIN_SET_VISIBLE", "ww", False),
    0x0507: ("WIN_SET_SIZE", "www", False),
    0x0508: ("WIN_SET_POS", "www", False),
    0x0509: ("WIN_SET_STYLE", "w", False),
    0x050A: ("WIN_SET_MODE", "w", False),
    0x050B: ("WIN_SET_ZORDER", "ww", False),
    0x050C: ("WIN_GET_SCREEN", "ww", False),
    0x050D: ("WIN_ACTIVATE", "w", False),
    0x0580: ("MSGBOX_TITLE_LIT", "s", False),
    0x0581: ("MSGBOX_TITLE_VAR", "w", False),
    0x0582: ("MSGBOX_TEXT_LIT", "s", False),
    0x0583: ("MSGBOX_TEXT_VAR", "w", False),
    0x0584: ("MSGBOX_SHOW", "wwww", False),
    0x0590: ("ABOUT_SET_INFO", "www", False),
    0x05A0: ("CURSOR_SET", "w", False),
    0x05B0: ("SYSMENU_ENABLE", "ww", False),
    0x05B1: ("SYSMENU_GET_EVENT", "w", False),
    0x05B2: ("SYSMENU_GET_STATE", "w", False),
    0x05B3: ("SYSMENU_CHECK", "ww", False),

    # Group 6: Input, Hooks & File Dialog
    0x0600: ("KEY_HOOK_SET", "a", False),
    0x0601: ("KEY_HOOK_CLEAR", "", False),
    0x0602: ("KEY_GET", "w", False),
    0x0603: ("INPUT_DIALOG", "www", False),
    0x0604: ("MOUSE_GET_POS", "ww", False),
    0x0610: ("FILE_DIALOG", "wwww", True),

    # Group 7: Resources & Saves
    0x0700: ("RES_LOAD", "w", False),
    0x0701: ("RES_SAVE", "w", False),
    0x0702: ("RES_LOAD_EXEC", "ww", True),
    0x0704: ("RES_FREE", "ww", False),
    0x0710: ("RES_LOAD_FILE_0", "www", False),
    0x0711: ("RES_LOAD_FILE_1", "www", False),
    0x0720: ("RES_LOAD_SLOT", "ww", False),

    # Group 8: MCI Multimedia
    0x0800: ("MIDI_PLAY", "w", False),
    0x0801: ("MIDI_STOP", "", False),
    0x0810: ("WAVE_PLAY", "w", False),
    0x0811: ("WAVE_STOP", "", False),
    0x0820: ("CD_PLAY", "w", False),
    0x0821: ("CD_STOP", "", False),
    0x0822: ("CD_SET_TRACK", "wwww", False),
    0x0830: ("AVI_PLAY", "w", False),
    0x0831: ("AVI_STOP", "w", False),
    0x0832: ("AVI_PAUSE", "w", False),
    0x0833: ("AVI_SET_RECT", "wwwww", False),
    0x0834: ("AVI_SET_WIN", "ww", False),
    0x0870: ("MEDIA_STATUS_ALL", "w", False),
    0x0871: ("MEDIA_STATUS_ID", "ww", False),
    0x0880: ("BEEP", "w", False),
}

TERMINATORS = set([0x0000, 0x0001, 0x0010, 0x0011, 0x0021, 0x002F, 0x0050, 0x0702])


def decode_one(buf, pc, known_bounds):
    n = len(buf)
    if pc + 2 > n:
        return None, pc, [], "Truncated opcode at 0x%04X" % pc

    op = read_u16(buf, pc)
    if op not in OPCODE_TABLE:
        return None, pc, [], "Unknown opcode 0x%04X at 0x%04X" % (op, pc)

    mnem, spec, yld = OPCODE_TABLE[op]
    cur = pc + 2
    args = []
    targets = []

    if spec == "text0":
        if cur + 2 <= n and read_u16(buf, cur) >= 0xFF00:
            args.append(decode_operand(read_u16(buf, cur)))
            cur += 2
        else:
            text, cur = read_sjis_cstr(buf, cur)
            args.append({"type": "str", "value": text})
    elif spec == "waitmark":
        if cur + 2 > n:
            return None, pc, [], "Truncated TEXT_WAIT_MARK at 0x%04X" % pc
        args.append(decode_operand(read_u16(buf, cur)))
        cur += 2
        text, cur = read_sjis_2chars(buf, cur)
        args.append({"type": "str", "value": text})
    elif spec == "btn00":
        if cur + 2 > n:
            return None, pc, [], "Truncated BTN_INIT at 0x%04X" % pc
        args.append(decode_operand(read_u16(buf, cur)))
        if cur + 4 <= n and (cur + 4 == n or read_u16(buf, cur + 4) in OPCODE_TABLE):
            args.append(decode_operand(read_u16(buf, cur + 2)))
            cur += 4
        else:
            cur += 2
    elif spec == "btn0f":
        if cur + 4 <= n:
            args.append(decode_operand(read_u16(buf, cur)))
            args.append(decode_operand(read_u16(buf, cur + 2)))
            cur += 4
        elif cur + 2 <= n:
            args.append(decode_operand(read_u16(buf, cur)))
            cur += 2
    elif spec in ("swjmp", "swcall"):
        if cur + 6 > n:
            return None, pc, [], "Truncated %s at 0x%04X" % (mnem, pc)
        args.append(decode_operand(read_u16(buf, cur)))
        args.append(decode_operand(read_u16(buf, cur + 2)))
        cur += 4
        tbl = []
        min_t = n
        for b in known_bounds:
            if b > cur and b < min_t:
                min_t = b
        while cur + 2 <= min_t:
            t = read_u16(buf, cur)
            if t >= n:
                break
            tbl.append(t)
            targets.append(t)
            if t > cur and t < min_t:
                min_t = t
            cur += 2
        if spec == "swcall" and len(tbl) > 0:
            args.append({"type": "addr", "value": tbl[0]})
            args.append({"type": "table", "targets": tbl[1:]})
        else:
            args.append({"type": "table", "targets": tbl})
    else:
        for ch in spec:
            if ch == "w":
                if cur + 2 > n:
                    return None, pc, [], "Truncated word arg for %s at 0x%04X" % (mnem, pc)
                args.append(decode_operand(read_u16(buf, cur)))
                cur += 2
            elif ch == "a":
                if cur + 2 > n:
                    return None, pc, [], "Truncated addr arg for %s at 0x%04X" % (mnem, pc)
                w = read_u16(buf, cur)
                cur += 2
                if w < 0xFF00:
                    args.append({"type": "addr", "value": w})
                    targets.append(w)
                else:
                    args.append(decode_operand(w))
            elif ch == "s":
                text, cur = read_sjis_cstr(buf, cur)
                args.append({"type": "str", "value": text})

    # 仅 0x0040 TASK_SPAWN(task, 0xFF, pc) 复用当前脚本缓冲区；
    # 0x0041 TASK_JUMP(task, 0xFF, pc) 跳转的是“目标任务”的脚本，不能加入本文件 CFG
    if op == 0x0040 and len(args) == 3:
        if args[1]["type"] == "imm" and args[1]["value"] == 0xFF:
            if args[2]["type"] == "imm" and args[2]["value"] < n:
                targets.append(args[2]["value"])

    ins = {
        "pc": pc,
        "size": cur - pc,
        "opcode": "0x%04X" % op,
        "op": mnem,
        "yield": yld,
        "args": args,
    }
    return ins, cur, targets, None


def find_initial_entries(buf):
    n = len(buf)
    entries = []
    pos = 0

    min_jmp_target = n
    while pos + 4 <= min_jmp_target and read_u16(buf, pos) == 0x0010:
        t = read_u16(buf, pos + 2)
        if t >= n:
            break
        entries.append(pos)
        if t > pos and t < min_jmp_target:
            min_jmp_target = t
        pos += 4

    if pos < n and pos not in entries:
        if read_u16(buf, pos) in OPCODE_TABLE:
            entries.append(pos)

    if not entries:
        entries.append(0)
    return entries


def decompile_bytecode(buf, script_name):
    n = len(buf)
    initial_entries = find_initial_entries(buf)
    external_entries = []

    insns = {}
    labels = set()
    queue = []
    seen_starts = set()
    warnings = []
    call_tables = set()

    def enqueue(addr, mark_label=True):
        if 0 <= addr < n:
            if mark_label:
                labels.add(addr)
            if addr not in seen_starts:
                seen_starts.add(addr)
                queue.append(addr)

    for e in initial_entries:
        enqueue(e, mark_label=True)

    def run_cfg():
        while queue:
            pc = queue.pop(0)
            while pc < n:
                if pc in insns:
                    break
                ins, nxt, tgts, err = decode_one(buf, pc, labels)
                if err is not None:
                    warnings.append(err)
                    break
                insns[pc] = ins
                op_val = int(ins["opcode"], 16)
                for t in tgts:
                    enqueue(t, mark_label=True)
                if op_val == 0x0022 and len(ins["args"]) == 2:
                    if ins["args"][1]["type"] == "imm":
                        call_tables.add(ins["args"][1]["value"])
                if op_val in TERMINATORS:
                    break
                pc = nxt

    run_cfg()

    data_covered = bytearray(n)
    for tbl_ofs in sorted(call_tables):
        cur = tbl_ofs
        min_t = n
        for lb in labels:
            if lb > cur and lb < min_t:
                min_t = lb
        while cur + 2 <= min_t and cur not in insns:
            t = read_u16(buf, cur)
            if t >= n or read_u16(buf, t) not in OPCODE_TABLE:
                break
            data_covered[cur] = 1
            data_covered[cur + 1] = 1
            enqueue(t, mark_label=True)
            if t > cur and t < min_t:
                min_t = t
            cur += 2
    run_cfg()

    # 补扫外部跨脚本直跳入口块
    while True:
        cov = bytearray(data_covered)
        for pc, ins in insns.items():
            for p in range(pc, min(pc + ins["size"], n)):
                cov[p] = 1

        added = False
        p = 0
        while p < n:
            if cov[p]:
                p += 1
                continue
            gap_start = p
            while p < n and not cov[p]:
                p += 1
            gap_end = p

            if all(buf[x] == 0 for x in range(gap_start, gap_end)):
                continue

            probe_pc = gap_start
            ok_steps = 0
            valid_probe = False
            while probe_pc < gap_end and ok_steps < 4:
                ins, nxt, _, err = decode_one(buf, probe_pc, labels)
                if err is not None or nxt > gap_end:
                    break
                ok_steps += 1
                op_val = int(ins["opcode"], 16)
                if op_val in TERMINATORS or nxt == gap_end or ok_steps >= 2:
                    valid_probe = True
                    break
                probe_pc = nxt

            if valid_probe:
                external_entries.append(gap_start)
                enqueue(gap_start, mark_label=True)
                added = True

        if not added:
            break
        run_cfg()

    covered = bytearray(data_covered)
    for pc, ins in insns.items():
        for p in range(pc, min(pc + ins["size"], n)):
            covered[p] = 1
    cov_bytes = sum(covered)

    gaps = []
    p = 0
    while p < n:
        if covered[p]:
            p += 1
            continue
        gs = p
        while p < n and not covered[p]:
            p += 1
        ge = p
        gaps.append({
            "start": "0x%04X" % gs,
            "end": "0x%04X" % ge,
            "len": ge - gs,
            "head": " ".join("%02X" % b for b in buf[gs : min(gs + 12, ge)]),
        })

    ordered = [insns[k] for k in sorted(insns.keys())]
    ir = {
        "script": script_name,
        "byte_size": n,
        "coverage_bytes": cov_bytes,
        "coverage_ratio": round(float(cov_bytes) / max(n, 1), 4),
        "entries": [{"index": i, "pc": e, "label": "L_%04X" % e} for i, e in enumerate(initial_entries)],
        "external_entries": [{"pc": e, "label": "L_%04X" % e} for e in sorted(set(external_entries))],
        "labels": ["L_%04X" % x for x in sorted(labels)],
        "warnings": warnings,
        "uncovered_gaps": gaps,
        "instructions": ordered,
    }
    return ir


def format_readable_ir(ir):
    lines = []
    lines.append(u"; Script: %s | Size: %d bytes | CFG Coverage: %d/%d (%.1f%%)" % (
        ir["script"], ir["byte_size"], ir["coverage_bytes"], ir["byte_size"], ir["coverage_ratio"] * 100.0
    ))
    lines.append(u"; Entries: " + u", ".join(u"[%d]->%s" % (e["index"], e["label"]) for e in ir["entries"]))
    if ir["external_entries"]:
        lines.append(u"; External Entries: " + u", ".join(e["label"] for e in ir["external_entries"]))
    if ir["warnings"]:
        lines.append(u"; Warnings (%d): %s" % (len(ir["warnings"]), u"; ".join(ir["warnings"][:5])))
    if ir["uncovered_gaps"]:
        lines.append(u"; Uncovered Gaps: " + u", ".join(
            u"%s-%s(%dB: %s)" % (g["start"], g["end"], g["len"], g["head"]) for g in ir["uncovered_gaps"][:4]
        ))
    lines.append(u"")

    label_set = set(ir["labels"])
    for ins in ir["instructions"]:
        lbl = "L_%04X" % ins["pc"]
        if lbl in label_set:
            lines.append(u"%s:" % lbl)
        formatted_args = []
        for a in ins["args"]:
            if a["type"] == "table":
                if len(a["targets"]) > 8:
                    head = u", ".join(u"L_%04X" % x for x in a["targets"][:6])
                    t_str = u"[%s, ... (%d cases)]" % (head, len(a["targets"]))
                else:
                    t_str = u"[" + u", ".join(u"L_%04X" % x for x in a["targets"]) + u"]"
                formatted_args.append(t_str)
            else:
                formatted_args.append(fmt_op(a))
        yld = u"  ; [YIELD]" if ins["yield"] else u""
        lines.append(u"  0x%04X  %-18s %s%s" % (
            ins["pc"], ins["op"], u", ".join(formatted_args), yld
        ))
    return u"\n".join(lines) + u"\n"


def process_bin(in_path, out_dir):
    with open(in_path, "rb") as f:
        buf = bytearray(f.read())
    name = os.path.basename(in_path)
    stem = name.replace("_unpacked.bin", "")
    ir = decompile_bytecode(buf, stem)

    if not os.path.exists(out_dir):
        os.makedirs(out_dir)

    json_path = os.path.join(out_dir, stem + "_ir.json")
    txt_path = os.path.join(out_dir, stem + "_ir.txt")

    with codecs.open(json_path, "w", "utf-8") as jf:
        jf.write(json.dumps(ir, ensure_ascii=False, indent=2))
    with codecs.open(txt_path, "w", "utf-8") as tf:
        tf.write(format_readable_ir(ir))

    extra = ""
    if ir["warnings"]:
        extra = " | WARN: " + ir["warnings"][0]
    elif ir["uncovered_gaps"]:
        g = ir["uncovered_gaps"][0]
        extra = " | GAP: %s-%s (%dB: %s)" % (g["start"], g["end"], g["len"], g["head"])

    print("[OK] %-12s | insns=%4d | cov=%5.1f%% | warns=%d%s" % (
        stem, len(ir["instructions"]), ir["coverage_ratio"] * 100.0, len(ir["warnings"]), extra
    ))
    return ir


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python decompile_sci_to_json.py ISD_unpacked ISD_decompiled")
        sys.exit(1)

    src = sys.argv[1]
    dst = sys.argv[2] if len(sys.argv) >= 3 else "ISD_decompiled"

    if os.path.isdir(src):
        total = 0
        warn_files = 0
        full_cov = 0
        for root, _, files in os.walk(src):
            for name in sorted(files):
                if name.endswith("_unpacked.bin"):
                    ir = process_bin(os.path.join(root, name), dst)
                    total += 1
                    if ir["warnings"]:
                        warn_files += 1
                    if ir["coverage_ratio"] >= 0.99:
                        full_cov += 1
        print("\nDone! Decompiled %d scripts | >=99%% cov: %d | with warnings: %d -> %s" % (
            total, full_cov, warn_files, dst
        ))
    else:
        process_bin(src, dst)