#!/usr/bin/env python3
"""Gauntlet host: static files + shared live session for the local network."""

from __future__ import annotations

import argparse
import json
import socket
import threading
import time
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
SESSION_PATH = ROOT / "session.json"
DEFAULT_PORT = 8765


class SessionHub:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.version = 0
        self.session: dict[str, Any] | None = None
        self.updated_at = 0.0
        self.clients: dict[str, float] = {}
        self.condition = threading.Condition(self.lock)
        self._load()

    def _load(self) -> None:
        if not SESSION_PATH.exists():
            return
        try:
            data = json.loads(SESSION_PATH.read_text(encoding="utf-8"))
            self.version = int(data.get("version") or 0)
            self.session = data.get("session")
            self.updated_at = float(data.get("updatedAt") or 0)
        except (OSError, ValueError, TypeError, json.JSONDecodeError):
            self.version = 0
            self.session = None

    def _save_unlocked(self) -> None:
        payload = {
            "version": self.version,
            "session": self.session,
            "updatedAt": self.updated_at,
        }
        tmp = SESSION_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload), encoding="utf-8")
        tmp.replace(SESSION_PATH)

    def touch_client(self, client_id: str | None) -> None:
        if not client_id:
            return
        now = time.time()
        self.clients[client_id] = now
        stale = [cid for cid, seen in self.clients.items() if now - seen > 45]
        for cid in stale:
            del self.clients[cid]

    def snapshot(self, client_id: str | None = None) -> dict[str, Any]:
        with self.lock:
            self.touch_client(client_id)
            return {
                "sync": True,
                "version": self.version,
                "session": self.session,
                "updatedAt": self.updated_at,
                "clients": len(self.clients),
            }

    def wait_for_change(self, since: int, client_id: str | None, timeout: float) -> dict[str, Any]:
        deadline = time.time() + timeout
        with self.condition:
            self.touch_client(client_id)
            while self.version <= since:
                remaining = deadline - time.time()
                if remaining <= 0:
                    break
                self.condition.wait(timeout=min(remaining, 5.0))
                self.touch_client(client_id)
            return {
                "sync": True,
                "version": self.version,
                "session": self.session,
                "updatedAt": self.updated_at,
                "clients": len(self.clients),
            }

    def put(self, body: dict[str, Any]) -> dict[str, Any]:
        client_id = str(body.get("clientId") or "") or None
        session = body.get("session")
        if session is not None and not isinstance(session, dict):
            raise ValueError("session must be an object")
        with self.condition:
            self.touch_client(client_id)
            self.version += 1
            self.session = session
            self.updated_at = time.time()
            self._save_unlocked()
            payload = {
                "sync": True,
                "version": self.version,
                "session": self.session,
                "updatedAt": self.updated_at,
                "clients": len(self.clients),
                "accepted": True,
            }
            self.condition.notify_all()
            return payload

    def clear(self, client_id: str | None = None) -> dict[str, Any]:
        with self.condition:
            self.touch_client(client_id)
            self.version += 1
            self.session = None
            self.updated_at = time.time()
            if SESSION_PATH.exists():
                SESSION_PATH.unlink()
            payload = {
                "sync": True,
                "version": self.version,
                "session": None,
                "updatedAt": self.updated_at,
                "clients": len(self.clients),
                "accepted": True,
            }
            self.condition.notify_all()
            return payload


HUB = SessionHub()


def _ip_rank(ip: str) -> tuple[int, str]:
    # Prefer normal home/office LAN addresses over Tailscale/CGNAT (100.x).
    if ip.startswith(("192.168.", "10.")) or ip.startswith(
        ("172.16.", "172.17.", "172.18.", "172.19.", "172.2", "172.30.", "172.31.")
    ):
        return (0, ip)
    if ip.startswith("100."):
        return (2, ip)
    return (1, ip)


def lan_ips() -> list[str]:
    found: set[str] = set()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            found.add(sock.getsockname()[0])
    except OSError:
        pass
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127."):
                found.add(ip)
    except OSError:
        pass
    return sorted(found, key=_ip_rank)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format: str, *args: Any) -> None:
        path = args[0] if args else ""
        if isinstance(path, str) and ("/api/" in path or path.startswith("GET /api")):
            return
        super().log_message(format, *args)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        super().end_headers()

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(HTTPStatus.NO_CONTENT)
        self.end_headers()

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        data = json.loads(raw.decode("utf-8") or "{}")
        if not isinstance(data, dict):
            raise ValueError("JSON body must be an object")
        return data

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _client_id(self) -> str | None:
        parsed = urlparse(self.path)
        from urllib.parse import parse_qs

        qs = parse_qs(parsed.query)
        values = qs.get("clientId") or []
        return values[0] if values else None

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/api/info":
            self._send_json(
                HTTPStatus.OK,
                {
                    "sync": True,
                    "version": HUB.version,
                    "clients": len(HUB.clients),
                    "host": True,
                },
            )
            return
        if path == "/api/session":
            from urllib.parse import parse_qs

            qs = parse_qs(parsed.query)
            since_raw = (qs.get("since") or ["-1"])[0]
            try:
                since = int(since_raw)
            except ValueError:
                since = -1
            wait = (qs.get("wait") or ["0"])[0] == "1"
            client_id = (qs.get("clientId") or [None])[0]
            if wait and since >= 0:
                payload = HUB.wait_for_change(since, client_id, timeout=25.0)
            else:
                payload = HUB.snapshot(client_id)
            self._send_json(HTTPStatus.OK, payload)
            return
        if path == "/api/events":
            self._sse(self._client_id())
            return
        if path == "/":
            self.path = "/index.html"
        return SimpleHTTPRequestHandler.do_GET(self)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/api/session":
            try:
                body = self._read_json()
                payload = HUB.put(body)
                self._send_json(HTTPStatus.OK, payload)
            except (ValueError, json.JSONDecodeError) as err:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(err)})
            return
        if parsed.path == "/api/session/clear":
            try:
                body = self._read_json()
            except (ValueError, json.JSONDecodeError):
                body = {}
            payload = HUB.clear(str(body.get("clientId") or "") or None)
            self._send_json(HTTPStatus.OK, payload)
            return
        self.send_error(HTTPStatus.NOT_FOUND)

    def do_PUT(self) -> None:  # noqa: N802
        self.do_POST()

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/api/session":
            payload = HUB.clear(self._client_id())
            self._send_json(HTTPStatus.OK, payload)
            return
        self.send_error(HTTPStatus.NOT_FOUND)

    def _sse(self, client_id: str | None) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        last = -1
        try:
            while True:
                payload = HUB.wait_for_change(last, client_id, timeout=15.0)
                if payload["version"] != last:
                    last = int(payload["version"])
                    data = json.dumps(payload)
                    message = f"event: session\ndata: {data}\n\n".encode("utf-8")
                    self.wfile.write(message)
                    self.wfile.flush()
                else:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            return


def main() -> None:
    parser = argparse.ArgumentParser(description="Host Gauntlet with live session sync")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--host", default="0.0.0.0")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    ips = lan_ips()
    lines = [
        "Gauntlet sync host is running",
        f"  This computer:  http://127.0.0.1:{args.port}/",
    ]
    wifi = [ip for ip in ips if _ip_rank(ip)[0] == 0]
    other = [ip for ip in ips if _ip_rank(ip)[0] != 0]
    if wifi:
        for ip in wifi:
            lines.append(f"  Phones on Wi-Fi: http://{ip}:{args.port}/")
    elif ips:
        for ip in ips:
            lines.append(f"  Other devices:  http://{ip}:{args.port}/")
    else:
        lines.append(f"  Other devices:  http://<your-lan-ip>:{args.port}/")
    for ip in other:
        lines.append(f"  Also available:  http://{ip}:{args.port}/")
    lines.append("If phones cannot connect, run start.bat once as Administrator")
    lines.append("(that opens Windows Firewall for port 8765).")
    lines.append("Everyone who opens that URL shares the same live session.")
    lines.append("Press Ctrl+C to stop.")
    print("\n".join(lines), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
