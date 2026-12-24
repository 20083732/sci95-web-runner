# -*- coding: utf-8 -*-
from __future__ import print_function
import os
import sys


def to_hex(buf):
    return " ".join("%02x" % b for b in buf)


def read_u16(buf, pos):
    return buf[pos] | (buf[pos + 1] << 8)


def read_u32(buf, pos):
    return (
        buf[pos]
        | (buf[pos + 1] << 8)
        | (buf[pos + 2] << 16)
        | (buf[pos + 3] << 24)
    )


def is_valid_header(buf):
    if len(buf) < 5:
        return False
    flags = buf[0]
    mode = flags & 0x07
    size = read_u32(buf, 1)
    # 有效头：mode 为 0/1/2，且声明大小在合理范围内 (1B ~ 64MB)
    return mode <= 2 and 0 < size <= 64 * 1024 * 1024


def unpack_sci_asset(raw_bytes):
    data = bytearray(raw_bytes)
    if len(data) < 5:
        raise ValueError("File is smaller than 5 bytes")

    # 未封装的原生 BMP
    if data[:2] == bytearray(b"BM"):
        return data, {"status": "plain_bmp", "raw_head": to_hex(data[:16])}

    # 自动识别是否启用了 XOR 0xFF 混淆
    use_xor = False
    if is_valid_header(data):
        use_xor = False
    else:
        xored = bytearray(b ^ 0xFF for b in data)
        if is_valid_header(xored):
            use_xor = True
        else:
            raise ValueError("Invalid ICE header: %s" % to_hex(data[:16]))

    src = bytearray(b ^ 0xFF for b in data) if use_xor else data
    flags = src[0]
    compressed = (flags & 0x80) != 0
    mode = flags & 0x07
    declared_size = read_u32(src, 1)

    info = {
        "xor_ff": use_xor,
        "compressed": compressed,
        "mode": mode,
        "declared_size": declared_size,
        "raw_head": to_hex(data[:16]),
    }

    if not compressed or mode == 0:
        out = src[5 : 5 + declared_size]
        info["actual_size"] = len(out)
        return out, info

    if mode == 1:
        strides = (320, 640, 1280, 2560)
    elif mode == 2:
        strides = (80, 160, 320, 640)
    else:
        raise ValueError("Unknown compression mode: %d" % mode)

    out = bytearray()
    pos = 5
    n = len(src)

    while pos < n and len(out) < declared_size:
        cmd = src[pos]
        pos += 1
        if cmd == 0x00:
            break
        elif cmd <= 0x3F:
            out.extend(src[pos : pos + cmd])
            pos += cmd
        elif cmd <= 0x7E:
            count = cmd - 0x3D
            out.extend([src[pos]] * count)
            pos += 1
        elif cmd == 0x7F:
            count = read_u16(src, pos)
            pos += 2
            out.extend([src[pos]] * count)
            pos += 1
        elif cmd <= 0xBE:
            count = cmd - 0x7E
            pair = [src[pos], src[pos + 1]]
            out.extend(pair * count)
            pos += 2
        elif cmd == 0xBF:
            count = read_u16(src, pos)
            pos += 2
            pair = [src[pos], src[pos + 1]]
            out.extend(pair * count)
            pos += 2
        else:
            p = src[pos]
            pos += 1
            count = cmd - 0xBD
            back = strides[p >> 6] - (p & 0x3F)
            start = len(out) - back
            if start < 0:
                raise ValueError(
                    "LZ backtrack out of range: pos=%d dst=%d back=%d"
                    % (pos - 2, len(out), back)
                )
            for i in range(count):
                out.append(out[start + i])

    info["actual_size"] = len(out)
    return out[:declared_size], info


def process_file(in_path, out_dir=None):
    with open(in_path, "rb") as f:
        raw = f.read()

    out_bytes, meta = unpack_sci_asset(raw)
    ext = ".bmp" if out_bytes[:2] == bytearray(b"BM") else ".bin"
    base_name = os.path.splitext(os.path.basename(in_path))[0] + ext
    if out_dir:
        if not os.path.exists(out_dir):
            os.makedirs(out_dir)
        out_path = os.path.join(out_dir, base_name)
    else:
        out_path = os.path.join(os.path.dirname(in_path), base_name)

    with open(out_path, "wb") as f:
        f.write(out_bytes)

    print(
        "[OK] %s -> %s | xor=%s mode=%s size=%d/%d"
        % (
            os.path.basename(in_path),
            os.path.basename(out_path),
            meta.get("xor_ff"),
            meta.get("mode"),
            meta.get("actual_size", len(out_bytes)),
            meta.get("declared_size", len(out_bytes)),
        )
    )


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage:")
        print("  Single file : python unpack_ibm.py SAMPLE.IBM")
        print("  Whole folder: python unpack_ibm.py <input_dir> <output_dir>")
        sys.exit(1)

    target = sys.argv[1]
    if os.path.isdir(target):
        out_folder = sys.argv[2] if len(sys.argv) >= 3 else target + "_unpacked"
        for root, _, files in os.walk(target):
            for name in sorted(files):
                if name.lower().endswith((".ibm", ".bin")):
                    full_in = os.path.join(root, name)
                    rel = os.path.relpath(root, target)
                    dest_dir = os.path.join(out_folder, rel)
                    try:
                        process_file(full_in, dest_dir)
                    except Exception as e:
                        print("[ERR] %s: %s" % (name, e))
    else:
        process_file(target)