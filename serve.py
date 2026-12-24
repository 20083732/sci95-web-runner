# -*- coding: utf-8 -*-
"""
SCI95 Web Runner Local Server (Python 2.7 / 3.x zero-dependency)
Automatically locates asset folders in the current directory OR parent directory,
handles macOS NFD/NFC Japanese filenames, supports HTTP Range for audio/video,
and serves /api/inventory for the frontend.
"""
from __future__ import print_function
import json
import os
import sys
import unicodedata

try:
    from http.server import HTTPServer, SimpleHTTPRequestHandler
    from urllib.parse import unquote, urlparse
except ImportError:
    from BaseHTTPServer import HTTPServer
    from SimpleHTTPServer import SimpleHTTPRequestHandler
    from urllib import unquote
    from urlparse import urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SEARCH_ROOTS = [BASE_DIR, os.path.dirname(BASE_DIR)]

FOLDER_ALIASES = {
    "ir": ["ISD_decomplied", "ISD_decompiled"],
    "bin": ["ISD_unpacked"],
    "img": ["IBM_unpacked"],
    "wav": ["WAV", "wav"],
    "bgm": ["BGM", "bgm"],
    "avi": ["AVI", "avi"],
}

EXTRA_MIME = {
    ".json": "application/json; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".bmp": "image/bmp",
    ".png": "image/png",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".avi": "video/x-msvideo",
    ".bin": "application/octet-stream",
}


def to_nfc(s):
    if sys.version_info[0] == 2 and not isinstance(s, unicode):
        s = s.decode("utf-8", "replace")
    return unicodedata.normalize("NFC", s)


def discover_assets():
    found_dirs = {}
    file_maps = {}
    inventory = {"dirs": {}, "files": {}}

    for key, candidates in FOLDER_ALIASES.items():
        chosen = None
        for root in SEARCH_ROOTS:
            for cname in candidates:
                p = os.path.join(root, cname)
                if os.path.isdir(p):
                    chosen = p
                    break
            if chosen:
                break

        found_dirs[key] = chosen
        file_maps[key] = {}
        inventory["dirs"][key] = os.path.relpath(chosen, BASE_DIR) if chosen else None
        inventory["files"][key] = []

        if chosen:
            try:
                names = sorted(os.listdir(chosen))
            except Exception:
                names = []
            for raw_name in names:
                if raw_name.startswith("."):
                    continue
                full = os.path.join(chosen, raw_name)
                if not os.path.isfile(full):
                    continue
                nfc = to_nfc(raw_name)
                file_maps[key][nfc.lower()] = full
                inventory["files"][key].append(nfc)

    return found_dirs, file_maps, inventory


FOUND_DIRS, FILE_MAPS, INVENTORY = discover_assets()


class SciRequestHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        SimpleHTTPRequestHandler.end_headers(self)

    def guess_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        if ext in EXTRA_MIME:
            return EXTRA_MIME[ext]
        return SimpleHTTPRequestHandler.guess_type(self, path)

    def send_json(self, obj, code=200):
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def send_file_range(self, fs_path):
        size = os.path.getsize(fs_path)
        ctype = self.guess_type(fs_path)
        range_hdr = self.headers.get("Range")
        start = 0
        end = size - 1
        status = 200

        if range_hdr and range_hdr.startswith("bytes="):
            spec = range_hdr[6:].split(",")[0].strip()
            parts = spec.split("-")
            try:
                if parts[0]:
                    start = int(parts[0])
                if len(parts) > 1 and parts[1]:
                    end = int(parts[1])
                if start >= size:
                    self.send_error(416, "Requested Range Not Satisfiable")
                    return
                end = min(end, size - 1)
                status = 206
            except ValueError:
                start, end, status = 0, size - 1, 200

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()

        with open(fs_path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def do_GET(self):
        parsed = urlparse(self.path)
        raw_path = unquote(parsed.path)
        if sys.version_info[0] == 2:
            raw_path = raw_path.decode("utf-8", "replace")
        norm_path = to_nfc(raw_path)

        if norm_path == "/api/inventory":
            global FOUND_DIRS, FILE_MAPS, INVENTORY
            FOUND_DIRS, FILE_MAPS, INVENTORY = discover_assets()
            self.send_json(INVENTORY)
            return
        if norm_path == "/manifest.json":
            for root in SEARCH_ROOTS:
                cand = os.path.join(root, "manifest.json")
                if os.path.isfile(cand):
                    self.send_file_range(cand)
                    return
            self.send_error(404, "Local manifest.json not found (BYOA)")
            return

        if norm_path.startswith("/assets/"):
            rel = norm_path[len("/assets/"):]
            parts = rel.split("/", 1)
            if len(parts) == 2:
                cat, fname = parts[0], parts[1]
                fmap = FILE_MAPS.get(cat, {})
                hit = fmap.get(to_nfc(fname).lower())
                if hit and os.path.isfile(hit):
                    self.send_file_range(hit)
                    return
            self.send_error(404, "Asset not found: %s" % norm_path)
            return

        if norm_path == "/" or norm_path == "":
            norm_path = "/index.html"
        fs_path = os.path.normpath(os.path.join(BASE_DIR, norm_path.lstrip("/")))
        if not fs_path.startswith(BASE_DIR) or not os.path.isfile(fs_path):
            self.send_error(404, "Not found")
            return
        self.send_file_range(fs_path)

    def log_message(self, fmt, *args):
        if args and len(args) >= 2 and str(args[1]) not in ("200", "206", "304"):
            sys.stderr.write("[HTTP %s] %s\n" % (args[1], args[0]))


def main():
    port = int(sys.argv[1]) if len(sys.argv) >= 2 else 8080
    print("====================================================")
    print("  SCI95 Web Runner Server (http://127.0.0.1:%d)" % port)
    print("====================================================")
    for key in ("ir", "bin", "img", "wav", "bgm", "avi"):
        d = INVENTORY["dirs"].get(key)
        cnt = len(INVENTORY["files"].get(key, []))
        status = "%s (%d files)" % (d, cnt) if d else "NOT FOUND"
        print("  %-4s : %s" % (key.upper(), status))
    print("----------------------------------------------------")
    print("Open in browser: http://127.0.0.1:%d/" % port)
    print("Press Ctrl+C to stop.\n")

    server = HTTPServer(("127.0.0.1", port), SciRequestHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")


if __name__ == "__main__":
    main()
