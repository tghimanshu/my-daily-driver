from __future__ import annotations

import os
import json
import mimetypes
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from .dashboard_data import build_dashboard_payload


ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "8787"))


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "DailyDriver/1.0"

    def do_GET(self):
        parsed = urlparse(self.path)
        route = parsed.path or "/"

        if route == "/api/health":
            self._send_json({"ok": True})
            return

        if route == "/api/dashboard":
            self._send_json(build_dashboard_payload())
            return

        if route == "/" or route == "/index.html":
            self._send_file(FRONTEND_DIR / "index.html")
            return

        if route.startswith("/assets/"):
            self._send_file(FRONTEND_DIR / "assets" / route.removeprefix("/assets/"))
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def log_message(self, format, *args):
        return

    def _send_json(self, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path):
        if not path.exists() or not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "Not Found")
            return

        body = path.read_bytes()
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


def serve(host: str = HOST, port: int = PORT):
    server = ThreadingHTTPServer((host, port), DashboardHandler)
    print(f"Daily Driver running at http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    serve(host=HOST, port=PORT)
