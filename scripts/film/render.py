"""Rebuild one WebGPU film after npm ci. Run with uv run python scripts/film/render.py.

The browser needs hardware WebGPU. Set CHROME to the browser executable if
it isn't detected. The local server receives one raw frame at a time from
an isolated browser profile, without exposing the checkout or storing frames.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from camera import DURATION, FPS, LOOP_SECONDS, dive, loop
from counter import stamp
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
BUILD = """
import { build } from "vite";
const out = await build({
    configFile: false, logLevel: "error",
    build: {write: false, lib: {entry: "scripts/film/renderer.ts", formats: ["iife"], name: "Film"}}
});
process.stdout.write(out[0].output[0].code);
"""


def encoder(output: Path, width: int, height: int) -> list[str]:
    # fmt: off
    common = [
        "ffmpeg", "-nostdin", "-v", "error", "-n", "-f", "rawvideo", "-pix_fmt", "rgba",
        "-s", f"{width}x{height}", "-r", str(50 if output.suffix == ".gif" else FPS), "-i", "pipe:",
    ]
    flags = "out_range=tv:flags=lanczos+accurate_rnd+full_chroma_int,format=yuv420p"
    if output.suffix == ".avif":
        # Independent frames. Tag the sRGB transfer and BT.601 matrix inside AV1 too.
        codec = [
            "-vf", f"scale=960:540:out_color_matrix=bt601:{flags}",
            "-color_range", "tv", "-colorspace", "smpte170m", "-color_trc", "iec61966-2-1",
            "-color_primaries", "bt709", "-c:v", "libsvtav1", "-svtav1-params",
            "color-primaries=1:transfer-characteristics=13:matrix-coefficients=6:color-range=0:lp=5",
            "-crf", "36", "-preset", "5", "-g", "1", "-loop", "0",
        ]
    elif output.suffix == ".gif":
        # GIF delays are whole centiseconds. Play all 720 frames at 20 ms each.
        # Sample a shared palette and buffer only the smaller frames for mapping.
        codec = [
            "-filter_complex", "[0:v]split[a][b];"
            "[a]select='not(mod(n,13))',scale=640:360:flags=lanczos,"
            "palettegen=max_colors=256:reserve_transparent=0[p];"
            "[b]scale=576:324:flags=lanczos[small];"
            "[small][p]paletteuse=dither=bayer:bayer_scale=3",
            "-loop", "0", "-gifflags", "-transdiff",
        ]
    elif width == 1280:
        codec = [
            "-vf", f"scale=out_color_matrix=bt709:{flags}", "-colorspace", "bt709", "-c:v", "libx264",
            "-preset", "fast", "-threads", "5", "-crf", "18", "-g", "120", "-movflags", "+faststart",
        ]
    else:
        codec = [
            "-vf", f"scale=out_color_matrix=bt709:{flags}", "-colorspace", "bt709", "-color_range", "tv",
            "-color_trc", "bt709", "-color_primaries", "bt709", "-c:v", "libx264", "-preset", "fast",
            "-threads", "9", "-crf", "16", "-profile:v", "high", "-level:v", "5.2", "-maxrate", "180M",
            "-bufsize", "220M", "-g", "120", "-movflags", "+faststart", "-metadata",
            "title=FractalFlow | Julia set, WebGPU deep zoom",
        ]
    # fmt: on
    return [*common, *codec, str(output)]


def render(output: Path, *, short_loop: bool = False):
    browser = (
        os.environ.get("CHROME")
        or shutil.which("google-chrome")
        or shutil.which("chromium")
        or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    )
    if not Path(browser).is_file():
        raise SystemExit("Set CHROME to the full path of a WebGPU-capable Chrome executable.")
    script = subprocess.check_output(["node", "--input-type=module", "-e", BUILD], cwd=ROOT)
    page = b'<!doctype html><meta charset="utf-8"><title>FractalFlow</title><script>' + script + b"</script>"
    if output.suffix != ".mp4" or short_loop:
        width, height, samples = 1280, 720, 3
        count = LOOP_SECONDS * FPS
        path = [loop(i / count) for i in range(count)]
    else:
        width, height, samples = 3840, 2160, 2
        path = [dive(i / FPS) for i in range(DURATION * FPS)]
    data = json.dumps(dict(width=width, height=height, ss=samples, path=path)).encode()
    secret = f"/{secrets.token_urlsafe(24)}/"
    stride = ((width + 63) // 64) * 256
    index = 0
    failure = None

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            if self.path == secret:
                body, kind = page, "text/html"
            elif self.path == secret + "path":
                body, kind = data, "application/json"
            else:
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            nonlocal index, failure
            if self.path == secret + "error":
                failure = self.rfile.read(min(4096, int(self.headers["Content-Length"]))).decode()
            elif self.path == f"{secret}frame/{index}" and self.headers.get("Content-Length") == str(
                stride * height
            ):
                try:
                    body = self.rfile.read(stride * height)
                    image = Image.frombytes("RGBA", (width, height), body, "raw", "RGBA", stride)
                    stamp(image, path[index]["scale"])
                    ffmpeg.stdin.write(image.tobytes())
                    index += 1
                    if index % 60 == 0:
                        print(f"{index}/{len(path)}", file=sys.stderr, flush=True)
                except Exception as exc:
                    failure = repr(exc)
            else:
                return self.send_error(400)
            self.send_response(204)
            self.end_headers()

    with HTTPServer(("127.0.0.1", 0), Handler) as server, tempfile.TemporaryDirectory() as profile:
        server.timeout = 1
        url = f"http://127.0.0.1:{server.server_port}{secret}"
        args = [
            browser,
            "--headless",
            "--disable-background-networking",
            "--no-default-browser-check",
            "--no-first-run",
            "--disable-sync",
            f"--user-data-dir={profile}",
            url,
        ]
        with subprocess.Popen(encoder(output, width, height), stdin=subprocess.PIPE) as ffmpeg:
            chrome = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                previous = 0
                last_update = time.monotonic()
                while index < len(path):
                    if previous != index:
                        last_update = time.monotonic()
                        previous = index
                    if time.monotonic() - last_update > 60 or chrome.poll() is not None:
                        raise RuntimeError("Browser stopped producing frames. Check hardware WebGPU.")
                    server.handle_request()
                    if failure is not None:
                        raise RuntimeError(failure)
            finally:
                chrome.terminate()
                try:
                    chrome.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    chrome.kill()
                    chrome.wait()
        if ffmpeg.returncode:
            raise RuntimeError(f"ffmpeg exited with {ffmpeg.returncode}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("artifacts/zoom.avif"),
        help=".avif or .gif for the infinite loop or .mp4 for the complete 4K dive",
    )
    parser.add_argument("--loop", action="store_true", help="encode the 720p loop as MP4")
    options = parser.parse_args()
    dest = options.out
    if dest.suffix not in {".avif", ".gif", ".mp4"} or dest.exists():
        parser.error("Choose a new .avif, .gif or .mp4 output path.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        file = Path(temp) / dest.name
        render(file, short_loop=options.loop)
        file.rename(dest)
