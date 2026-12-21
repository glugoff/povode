"""Private, bounded API for explicitly shared route snapshots."""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
import zlib
from collections import deque
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread

ID = re.compile(r"[A-Za-z0-9_-]{16}\Z")
MAX_BODY = 1024 * 1024
MAX_POINTS = 25000
MAX_DB = 256 * 1024 * 1024
NUMBER = re.compile(r"(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)\Z")
COORDINATE = re.compile(r"-?[0-9]{1,3}(?:\.[0-9]{1,5})?\Z")
TOGGLES = {"double", "roads", "roadDouble", "ruler", "rulerEach", "trackEach", "marks", "hideMarkLabels", "satellite"}
NUMBERS = {"fuel", "speed", "fuelPrice", "roadFuel", "roadSpeed", "roadFuelPrice"}
MARK_COLORS = frozenset({"red", "amber", "green", "teal", "blue", "purple"})
COORDINATES = {"via": (1, 24), "roadVia": (2, 26), "line": (1, 100)}

def validate_tracks(value):
    if len(value) > 350_000:
        raise ValueError()
    items = json.loads(value)
    if not isinstance(items, list) or not 1 <= len(items) <= 20:
        raise ValueError()
    count = 0
    for item in items:
        if not isinstance(item, list) or len(item) not in (3, 4):
            raise ValueError()
        if len(item) == 4 and (not isinstance(item[3], str) or item[3] not in MARK_COLORS):
            raise ValueError()
        name, manual, parts = item[:3]
        if (not isinstance(name, str) or not 1 <= len(name) <= 80 or name != name.strip()
                or any(ord(c) < 32 or ord(c) == 127 for c in name)
                or type(manual) is not int or manual not in (0, 1)
                or not isinstance(parts, list) or not parts):
            raise ValueError()
        for part in parts:
            if not isinstance(part, list) or len(part) < 2:
                raise ValueError()
            count += len(part)
            if count > 12_000:
                raise ValueError()
            for point in part:
                if (not isinstance(point, list) or len(point) != 2
                        or any(type(c) not in (int, float) for c in point)
                        or not -90 <= point[0] <= 90 or not -180 <= point[1] <= 180):
                    raise ValueError()

def validate_options(raw):
    if not isinstance(raw, dict):
        raise ValueError()
    clean = {}
    for key, value in sorted(raw.items()):
        if not isinstance(value, str) or not value:
            raise ValueError()
        if key in TOGGLES:
            if value != "1":
                raise ValueError()
        elif key in NUMBERS:
            if len(value) > 12 or not NUMBER.fullmatch(value) or float(value) <= 0:
                raise ValueError()
        elif key == "markers":
            if len(value) > 13000:
                raise ValueError()
            entries = json.loads(value)
            if not isinstance(entries, list) or not 1 <= len(entries) <= 30:
                raise ValueError()
            for item in entries:
                if not isinstance(item, list) or len(item) not in (3, 4):
                    raise ValueError()
                if len(item) == 4 and (not isinstance(item[3], str) or item[3] not in MARK_COLORS):
                    raise ValueError()
                lat, lng, label = item[:3]
                if (type(lat) not in (int, float) or type(lng) not in (int, float)
                        or not -90 <= lat <= 90 or not -180 <= lng <= 180
                        or not isinstance(label, str) or not label.strip() or len(label) > 60
                        or any(ord(c) < 32 or ord(c) == 127 for c in label)):
                    raise ValueError()
        elif key == "tracks":
            validate_tracks(value)
        elif key in COORDINATES:
            min_points, max_points = COORDINATES[key]
            if len(value) > 2400:
                raise ValueError()
            parts = value.split(";")
            if not min_points <= len(parts) <= max_points:
                raise ValueError()
            for item in parts:
                pair = item.split(",")
                if (len(pair) != 2 or not all(COORDINATE.fullmatch(p) for p in pair)
                        or abs(float(pair[0])) > 90 or abs(float(pair[1])) > 180):
                    raise ValueError()
        else:
            raise ValueError()
        clean[key] = value
    if "roadVia" in clean and clean.get("roads") != "1":
        raise ValueError()
    if "hideMarkLabels" in clean and (clean.get("marks") != "1" or "markers" not in clean):
        raise ValueError()
    if "markers" in clean and clean.get("marks") != "1":
        raise ValueError()
    return clean

def location(p):
    return (isinstance(p, list) and len(p) == 2
            and all(type(v) in (float, int) for v in p)
            and -85 <= p[0] <= 85 and -180 <= p[1] <= 180)

def encode(value):
    if not isinstance(value, dict):
        raise ValueError()
    options = validate_options(value.get("options", {}))
    if "route" not in value:
        has_road = options.get("roads") == "1" and "roadVia" in options
        has_marks = options.get("marks") == "1" and "markers" in options
        if (not has_road and not has_marks and "tracks" not in options) or "via" in options:
            raise ValueError()
        return json.dumps({"options": options}, separators=(",", ":"), allow_nan=False).encode("utf-8")
    line = value.get("route")
    a, b, distance = (value.get(key) for key in ("a", "b", "distanceM"))
    if (not isinstance(line, list) or not 2 <= len(line) <= MAX_POINTS
            or not location(a) or not location(b) or not all(map(location, line))
            or type(distance) not in (float, int) or not 0 <= distance <= 40_000_000):
        raise ValueError()
    locks = value.get("locks", [])
    if not isinstance(locks, list) or len(locks) > 64 or any(
            not isinstance(x, str) or len(x) > 160 for x in locks):
        raise ValueError()
    stored = dict(route=line, a=a, b=b, distanceM=distance, locks=locks)
    if options:
        stored["options"] = options
    return json.dumps(stored, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")

def open_store(path, *, check_same_thread=True):
    db = sqlite3.connect(path, timeout=3, check_same_thread=check_same_thread)
    page_size = db.execute("PRAGMA page_size").fetchone()[0]
    db.execute(f"PRAGMA max_page_count={MAX_DB // page_size}")
    db.execute("""CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY, digest BLOB NOT NULL UNIQUE, payload BLOB NOT NULL
    ) WITHOUT ROWID""")
    db.commit()
    return db

class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(3)

    def log_message(self, *args):
        pass

    def body(self, status, payload):
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def json(self, status, obj):
        self.body(status, json.dumps(obj, ensure_ascii=False).encode())

    def do_GET(self):
        prefix = "/api/shared/"
        route_id = self.path.removeprefix(prefix)
        if not self.path.startswith(prefix) or not ID.fullmatch(route_id):
            return self.json(404, {"code": "not_found"})
        row = self.server.db.execute("SELECT payload FROM shares WHERE id=?", (route_id,)).fetchone()
        if row is None:
            return self.json(404, {"code": "not_found"})
        self.body(200, zlib.decompress(row[0]))

    def do_POST(self):
        if self.path != "/api/shared":
            return self.json(404, {"code": "not_found"})
        if self.headers.get_content_type() != "application/json":
            return self.json(415, {"code": "content_type"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.json(400, {"code": "bad_snapshot"})
        if size > MAX_BODY:
            return self.json(413, {"code": "too_large"})
        if size <= 0:
            return self.json(400, {"code": "bad_snapshot"})
        try:
            snapshot = json.loads(self.rfile.read(size))
            payload = encode(snapshot)
            result = {"optionsStored": True} if snapshot.get("options") else {}
        except (ValueError, TypeError, RecursionError, TimeoutError):
            return self.json(400, {"code": "bad_snapshot"})
        if len(payload) > MAX_BODY:
            return self.json(413, {"code": "too_large"})
        db = self.server.db
        digest = hashlib.sha256(payload).digest()
        row = db.execute("SELECT id FROM shares WHERE digest=?", (digest,)).fetchone()
        if row is not None:
            return self.json(200, {"id": row[0], **result})
        now = time.monotonic()
        writes = self.server.writes
        while writes and writes[0] <= now - 60:
            writes.popleft()
        if len(writes) >= 40:
            return self.json(429, {"code": "save_busy"})
        try:
            with db:
                route_id = secrets.token_urlsafe(12)
                db.execute("INSERT INTO shares VALUES (?, ?, ?)", (route_id, digest, zlib.compress(payload, 3)))
        except sqlite3.OperationalError as err:
            code = getattr(err, "sqlite_errorcode", None)
            if code == sqlite3.SQLITE_FULL:
                return self.json(507, {"code": "store_full"})
            return self.json(503, {"code": "store_unavailable"})
        writes.append(now)
        self.json(201, {"id": route_id, **result})

class ShareServer(HTTPServer):
    def handle_error(self, request, client_address):
        # Never emit requests, client addresses or snapshot contents.
        pass

def start_share_server(path, port):
    # Open and validate the persistent SQLite file before declaring readiness.
    server = ShareServer(("127.0.0.1", port), Handler)
    def serve():
        server.serve_forever()
    # Requests are serialized by this listener; the engine has its own listener.
    server.db = open_store(path, check_same_thread=False)
    server.writes = deque()
    Thread(target=serve, name="route-shares", daemon=True).start()
    return server

def backup(db_path, target_path):
    target = Path(target_path)
    temp = target.with_suffix(target.suffix + ".new")
    from contextlib import closing
    with closing(sqlite3.connect(Path(db_path).resolve().as_uri() + "?mode=ro", uri=True)) as source:
        with closing(sqlite3.connect(temp)) as dest:
            source.backup(dest, pages=32, sleep=0.1)
    os.replace(temp, target)

if __name__ == "__main__":
    import sys
    backup(sys.argv[1], sys.argv[2])
