# -*- coding: utf-8 -*-
from __future__ import print_function
import codecs
import os
import sys


def read_u16(buf, pos):
    return buf[pos] | (buf[pos + 1] << 8)


def read_u32(buf, pos):
    return (
        buf[pos]
        | (buf[pos + 1] << 8)
        | (buf[pos + 2] << 16)
        | (buf[pos + 3] << 24)
    )


def unpack_sci(raw_bytes):
    data = bytearray(raw_bytes)
    if len(data) < 5:
        return data

    mode = data[0] & 0x07
    size = read_u32(data, 1)
    if mode > 2 or size == 0 or size > 64 * 1024 * 1024:
        xored = bytearray(b ^ 0xFF for b in data)
        if (xored[0] & 0x07) <= 2 and 0 < read_u32(xored, 1) <= 64 * 1024 * 1024:
            data = xored
        else:
            return data

    flags = data[0]
    compressed = (flags & 0x80) != 0
    mode = flags & 0x07
    declared_size = read_u32(data, 1)

    if not compressed or mode == 0:
        return data[5 : 5 + declared_size]

    strides = (320, 640, 1280, 2560) if mode == 1 else (80, 160, 320, 640)
    out = bytearray()
    pos = 5
    n = len(data)

    while pos < n and len(out) < declared_size:
        cmd = data[pos]
        pos += 1
        if cmd == 0x00:
            break
        elif cmd <= 0x3F:
            out.extend(data[pos : pos + cmd])
            pos += cmd
        elif cmd <= 0x7E:
            out.extend([data[pos]] * (cmd - 0x3D))
            pos += 1
        elif cmd <= 0x7F:
            cnt = read_u16(data, pos)
            pos += 2
            out.extend([data[pos]] * cnt)
            pos += 1
        elif cmd <= 0xBE:
            pair = [data[pos], data[pos + 1]]
            out.extend(pair * (cmd - 0x7E))
            pos += 2
        elif cmd <= 0xBF:
            cnt = read_u16(data, pos)
            pos += 2
            pair = [data[pos], data[pos + 1]]
            out.extend(pair * cnt)
            pos += 2
        else:
            p = data[pos]
            pos += 1
            cnt = cmd - 0xBD
            back = strides[p >> 6] - (p & 0x3F)
            start = len(out) - back
            if start < 0:
                raise ValueError("LZ backtrack out of range at pos=%d" % (pos - 2))
            for i in range(cnt):
                out.append(out[start + i])

    return out[:declared_size]


def is_sjis_lead(b):
    return (0x81 <= b <= 0x9F) or (0xE0 <= b <= 0xFC)


def is_sjis_trail(b):
    return (0x40 <= b <= 0x7E) or (0x80 <= b <= 0xFC)


def extract_sjis_strings(buf, min_chars=2):
    results = []
    n = len(buf)
    i = 0
    while i < n:
        start = i
        j = i
        char_count = 0
        has_jp = False

        while j < n:
            b = buf[j]
            if b == 0x00:
                break
            if is_sjis_lead(b) and (j + 1) < n and is_sjis_trail(buf[j + 1]):
                j += 2
                char_count += 1
                has_jp = True
            elif 0xA1 <= b <= 0xDF:
                j += 1
                char_count += 1
                has_jp = True
            elif 0x20 <= b <= 0x7E:
                j += 1
                char_count += 1
            else:
                char_count = 0
                break

        if j < n and buf[j] == 0x00 and char_count >= min_chars and has_jp:
            raw_str = bytes(buf[start:j])
            try:
                text = raw_str.decode("cp932")
                results.append((start, j - start, text))
                i = j + 1
                continue
            except Exception:
                pass
        i += 1
    return results


def dump_isd(in_path, out_dir=None):
    with open(in_path, "rb") as f:
        raw = f.read()

    code = unpack_ice(raw)
    stem = os.path.splitext(os.path.basename(in_path))[0]

    if out_dir:
        if not os.path.exists(out_dir):
            os.makedirs(out_dir)
        base = os.path.join(out_dir, stem)
    else:
        base = os.path.join(os.path.dirname(in_path), stem)

    # 1. 解压后的原始字节码
    bin_path = base + "_unpacked.bin"
    with open(bin_path, "wb") as f:
        f.write(code)

    # 2. 提取日文文本清单 (UTF-8)
    strings = extract_sjis_strings(code)
    txt_path = base + "_strings.txt"
    with codecs.open(txt_path, "w", "utf-8") as f:
        f.write(u"# File: %s | Unpacked size: %d bytes\n\n" % (os.path.basename(in_path), len(code)))
        for ofs, length, text in strings:
            f.write(u"[OFS=0x%04X | LEN=%3d] %s\n" % (ofs, length, text))

    # 3. 入口偏移表与预览
    asm_path = base + "_preview.txt"
    with codecs.open(asm_path, "w", "utf-8") as f:
        f.write(u"=== Entry Offset Table ===\n")
        first_target = read_u16(code, 0) if len(code) >= 2 else 0
        table_end = min(first_target, 0x80, len(code))
        for pos in range(0, table_end, 2):
            f.write(u"  Entry[%02d] -> 0x%04X\n" % (pos // 2, read_u16(code, pos)))

        f.write(u"\n=== Extracted Strings (%d items) ===\n" % len(strings))
        for ofs, length, text in strings:
            f.write(u"  0x%04X: %s\n" % (ofs, text))

    print(
        "[OK] %s -> %d bytes (%d strings)"
        % (os.path.basename(in_path), len(code), len(strings))
    )
    return os.path.basename(in_path), strings


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage:")
        print("  Single file : python parse_isd.py TASK2.ISD")
        print("  Whole folder: python parse_isd.py ISD ISD_unpacked")
        sys.exit(1)

    target = sys.argv[1]
    if os.path.isdir(target):
        out_folder = sys.argv[2] if len(sys.argv) >= 3 else target + "_unpacked"
        if not os.path.exists(out_folder):
            os.makedirs(out_folder)

        ok_cnt = 0
        err_cnt = 0
        merged = []

        for root, _, files in os.walk(target):
            for name in sorted(files):
                if name.startswith("."):
                    continue
                full_in = os.path.join(root, name)
                rel = os.path.relpath(root, target)
                dest_dir = out_folder if rel == "." else os.path.join(out_folder, rel)
                try:
                    fname, strs = dump_isd(full_in, dest_dir)
                    merged.append((fname, strs))
                    ok_cnt += 1
                except Exception as e:
                    err_cnt += 1
                    print("[SKIP/ERR] %s: %s" % (name, e))

        merged_path = os.path.join(out_folder, "ALL_STRINGS_MERGED.txt")
        with codecs.open(merged_path, "w", "utf-8") as mf:
            for fname, strs in merged:
                mf.write(u"========================================\n")
                mf.write(u"FILE: %s (%d strings)\n" % (fname, len(strs)))
                mf.write(u"========================================\n")
                for ofs, length, text in strs:
                    mf.write(u"[0x%04X] %s\n" % (ofs, text))
                mf.write(u"\n")

        print(
            "\nDone! Parsed: %d, Skipped/Failed: %d -> %s"
            % (ok_cnt, err_cnt, out_folder)
        )
    else:
        dump_isd(target)