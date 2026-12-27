# SCI95 Web Runner

[![SWH](https://archive.softwareheritage.org/badge/origin/https://github.com/20083732/sci95-web-runner/)](https://archive.softwareheritage.org/browse/origin/?origin_url=https://github.com/20083732/sci95-web-runner)


A clean-room digital preservation toolchain and zero-dependency web runtime for legacy Windows 95 mixed-mode CD-ROM software built on the SCI95 bytecode virtual machine.

## Preservation Motivation

Windows 95 mixed-mode CD-ROM software typically depends on physical optical media (combining a data track with CD-DA audio tracks), proprietary asset compression, and legacy Win32/MCI APIs. As optical discs physically degrade and modern operating systems drop compatibility, both executable logic and audio-visual assets risk permanent loss.

This project separates **offline binary extraction** from an **open-web-standards runtime** (vanilla HTML, CSS, ES Modules, Canvas 2D, and HTML5 Media Elements), allowing legacy titles to be inspected and executed across modern platforms without third-party dependencies or native OS emulators.

## Key Capabilities

* **Offline Asset Decompression & Bytecode Extraction (`extractor/`)**
  * Zero-dependency Python (2.7 / 3.x) utilities supporting automatic XOR `0xFF` obfuscation detection, uncompressed Mode 0 payloads, and Mode 1/2 stride-based LZ/RLE decompression into standard `.bmp` images and raw script binaries.
  * Control-Flow Graph (CFG) disassembler covering 156 opcodes (`0x0000`–`0x0880`), with `CALL_TABLE` (`0x0022`) pointer-table discovery, external entry-point gap probing, JSON IR generation, readable disassembly export, and per-script byte-coverage / uncovered-gap reporting.
* **32-Task Cooperative Virtual Machine (`js/vm.js`)**
  * Dual-view execution combining structured JSON IR with raw unpacked binary memory (`CALL_TABLE`, `ARR_GET`/`ARR_SET`, `MEM_READ`/`MEM_WRITE`).
  * Supports 32 cooperative tasks, 64 global numeric registers (`G`), 128 global string registers (`S`), 32 per-task local registers (`L`), interactive sprite buttons, text menus, and Win95-style modal/input dialogs.
* **8-bit Paletted & 24-bit Multi-Window Graphics (`js/bmp.js`, `js/graphics.js`)**
  * Pure JavaScript Windows BMP decoder (uncompressed 8-bit indexed and 24/32-bit RGB) that preserves 8-bit palette indices for accurate color-key transparency.
  * 32 offscreen 8-bit indexed buffers, 16 draggable 24-bit windows, 32 rectangle snapshots, tiling, and multi-mode transitions (dither, scanline, fade, and bit-plane).
* **Audio, CD-DA & Legacy Video Handling (`js/audio.js`)**
  * One-shot and looping WAV playback, plus CD-DA BGM emulation via locally ripped audio tracks in `BGM/` (with automatic track-number alignment for mixed-mode CD offsets).
  * Video overlay supporting `.mp4`/`.webm`/`.avi` with an automatic 1.2-second skip fallback when browsers cannot decode legacy Win95 AVI codecs.
* **Built-in Browser Debugger (`index.html`, `js/main.js`)**
  * Real-time asset directory inventory check, active 32-task scheduler table, live non-zero `G`/`S` variable inspector, recent opcode trace, pause/single-step execution, and virtual desktop resolution/scaling controls (`640×480` / `800×600`).

## Repository Structure

```text
sci95-web-runner/
├── extractor/
│   ├── unpack_ibm.py             # Decompress proprietary image/binary assets to .bmp/.bin
│   ├── parse_isd.py              # Unpack .ISD scripts to raw bytecode & Shift-JIS previews
│   └── decompile_sci_to_json.py  # 156-opcode CFG decompiler -> JSON IR & disassembly
├── css/
│   └── style.css                 # Runner UI and Win95 window/dialog styling
├── docs/
│   ├── SCI95_CFG_Atlas.pdf                 #  Architectural flowcharts 
│   └── SCI95_Reverse_Engineering_EN.pdf    #  Byte-level specification
├── js/
│   ├── audio.js                  # WAV, CD-DA track emulation, and video overlay manager
│   ├── bmp.js                    # Pure JS 8-bit paletted & 24/32-bit BMP decoder
│   ├── config.js                 # BYOA manifest and asset URL resolver
│   ├── graphics.js               # Dual-buffer & multi-window Canvas 2D compositor
│   ├── main.js                   # Frame loop, input bindings, and live debugger UI
│   └── vm.js                     # 32-task cooperative bytecode virtual machine
├── index.html                    # Web runtime entry point
├── serve.py                      # Zero-dependency local HTTP server (Range + NFD/NFC)
├── manifest.example.json         # Example resource manifest schema
├── .gitignore
├── LICENSE
├── README.md
└── README_CN.md
```

## Quick Start (BYOA — Bring Your Own Assets)

This repository contains **no copyrighted game assets, binaries, scripts, or audio files**. You must provide assets extracted locally from your own legally owned copy of compatible media.

### 1. Extract Assets Offline

```bash
# 1) Unpack compressed bitmap assets to standard .bmp files
python extractor/unpack_ibm.py <path/to/IBM_dir> IBM_unpacked

# 2) Unpack .ISD script files to raw binary bytecode (*_unpacked.bin)
python extractor/parse_isd.py <path/to/ISD_dir> ISD_unpacked

# 3) Decompile unpacked script binaries into JSON IR (*_ir.json)
python extractor/decompile_sci_to_json.py ISD_unpacked ISD_decompiled
```

### 2. Prepare Local Asset Layout & Manifest

Place your extracted folders and a local `manifest.json` (following the structure in `manifest.example.json`) either inside `sci95-web-runner/` or in its **parent directory** (so the repository directory stays clean):

```text
workspace/
├── manifest.json         # Generated locally from your original resource index
├── ISD_decompiled/       # *_ir.json files (also accepts ISD_decomplied/)
├── ISD_unpacked/         # *_unpacked.bin files for raw memory & table lookups
├── IBM_unpacked/         # Standard .bmp (or .png) images
├── WAV/                  # Uncompressed .wav sound effects and loops
├── BGM/                  # Ripped CD-DA audio tracks (.m4a/.aac/.mp3/.ogg/.wav/.flac)
├── AVI/                  # Optional video files (transcoded .mp4/.webm preferred)
└── sci95-web-runner/
```

> **Legacy AVI Transcoding (Optional):** Modern browsers cannot decode 1990s Indeo/Cinepak AVI streams natively. The runner automatically skips undecodable AVI clips after 1.2 seconds, or you can transcode them locally so the runner prefers the modern container:
> ```bash
> ffmpeg -i AVI/INTRO.AVI -c:v libx264 -pix_fmt yuv420p -c:a aac AVI/INTRO.mp4
> ```

### 3. Launch the Local Server

```bash
cd sci95-web-runner
python serve.py          # Default: http://127.0.0.1:8080/ (pass a port number to override)
```

`serve.py` runs on Python 2.7 and 3.x with zero external packages. It automatically detects asset folders and `manifest.json` in the current or parent directory, normalizes macOS NFD/NFC Japanese filenames, and supports HTTP `Range` requests for audio/video seeking.

Open `http://127.0.0.1:8080/` in your browser and click **Start TASK0** to unlock browser audio and boot the VM.

## Controls & Debugger

* **Left Click / `Enter` / `Space`**: Confirm selection, advance text, dismiss wait markers, or skip active video.
* **Right Click / `Esc`**: Cancel (`BTN_WAIT` / `MENU_WAIT` returns `0xFF`) or skip active video.
* **Hold `Ctrl`**: Fast-forward text output.
* **Top Toolbar**: Restart `TASK0`, Pause/Resume, Single-Step opcode execution, Skip Text, Auto-Skip AVI, independent BGM/WAV mute toggles, virtual desktop resolution (`640×480` / `800×600`), display scaling, and debug drawer toggle.

## Current Scope & Roadmap

**Current MVP (`v0.1`):**
* Save/load opcodes (`0x0701`, `0x0710`, `0x0711`) currently persist `G`/`S` variable snapshots to browser `localStorage` (`sci95_save_*`).
* Peripheral Win32/MCI opcodes such as MIDI playback (`0x0800`–`0x0801`), native OS file dialogs (`0x0610`), cursor/system-menu hooks, and viewport clipping are currently minimal stubs or no-ops.

**Planned:**
* Automated `.lst` resource index parser to generate `manifest.json` directly.
* Byte-level native `.SAV` binary file import/export compatibility.
* Copyright-free synthetic test cartridge and automated unit/round-trip test suite.
* Standalone binary format and bytecode specification (`docs/FORMAT_SPEC.md`).

## Legal & Preservation Notice

This project is an independent, clean-room software preservation effort created strictly for research, interoperability, and archival purposes. No original executable code, scripts, dialogue, artwork, or audio recordings are included in or distributed with this repository. All original trademarks and copyrights remain the property of their respective owners.

## License

Licensed under the [MIT License](LICENSE).