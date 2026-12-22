#!/usr/bin/env python3
"""Server for the Vault planner.  Run:  vault-planner [--vault FOLDER]

Serves the web app, the parts catalog scanned from your Vault folder (read only),
STL stats, preview meshes, the original STL files, saved plans, the filament
inventory and 3MF export. No Vault files are part of this project.

Environment variables (command line options win):
  VAULT_ROOT    folder with the Vault STLs       [chosen in the web page]
  VAULT_CACHE   stats + preview cache            [per-user cache folder]
  VAULT_DATA    saved plans, filaments, config   [per-user data folder]
  VAULT_HOSTS   extra host names allowed to reach the server, comma separated
"""
import argparse
import gzip
import hashlib
import ipaddress
import json
import os
import re
import shutil
import socket
import sys
import threading
import time
import uuid
import webbrowser
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse

from . import catalog

HERE = os.path.dirname(os.path.abspath(__file__))


def user_dir(kind):
    """Per-user folder for this app; kind is "data" or "cache"."""
    home = os.path.expanduser("~")
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.path.join(home, "AppData", "Local")
        return os.path.join(base, "vault-planner", kind)
    if sys.platform == "darwin":
        return os.path.join(home, "Library", "Application Support" if kind == "data" else "Caches", "vault-planner")
    var, default = ("XDG_DATA_HOME", ".local/share") if kind == "data" else ("XDG_CACHE_HOME", ".cache")
    return os.path.join(os.environ.get(var) or os.path.join(home, default), "vault-planner")


BODY_MAX = 8 * 1024 * 1024
BIG = 150 * 1024 * 1024          # files above this are processed one at a time (memory)
MESH_VERSION = "v6"

ROOT = ""             # the Vault folder, "" until chosen
locked = False        # set by --vault / VAULT_ROOT: the web page cannot change it
CACHE = DATA = STATS_FILE = MESH_DIR = PLANS_DIR = FILAMENTS_FILE = CONFIG_FILE = EXPORT_DIR = ""
lock = threading.Lock()
parts = []
by_id = {}
stats = {}
pending = {}      # pid -> future
errors = {}
pool = None
export_pool = None
workers = 3
prebuild = False


def init_dirs(cache, data):
    global CACHE, DATA, STATS_FILE, MESH_DIR, PLANS_DIR, FILAMENTS_FILE, CONFIG_FILE, EXPORT_DIR
    CACHE, DATA = os.path.abspath(cache), os.path.abspath(data)
    STATS_FILE = os.path.join(CACHE, "stats.json")
    MESH_DIR = os.path.join(CACHE, "mesh6")
    EXPORT_DIR = os.path.join(CACHE, "exports")
    PLANS_DIR = os.path.join(DATA, "plans")
    FILAMENTS_FILE = os.path.join(DATA, "filaments.json")
    CONFIG_FILE = os.path.join(DATA, "config.json")
    for d in (MESH_DIR, PLANS_DIR, EXPORT_DIR):
        os.makedirs(d, exist_ok=True)


def find_vault(path):
    """The Vault folder at or directly below path (it holds "… DRAWERS" / "… SUSTAINERS"), else None.

    Only lists two levels, so pointing it at a huge folder by mistake stays cheap."""
    def subdirs(d):
        try:
            return sorted(e.path for e in os.scandir(d) if e.is_dir() and not e.name.startswith("."))
        except OSError:
            return []

    def is_vault(d):
        return any(os.path.basename(x).endswith(("DRAWERS", "SUSTAINERS")) for x in subdirs(d))

    if is_vault(path):
        return path
    found = [d for d in subdirs(path) if is_vault(d)]
    return found[0] if len(found) == 1 else None


def set_root(path):
    global ROOT, parts, by_id
    scanned = catalog.scan(path)
    with lock:
        ROOT, parts = path, scanned
        by_id = {p["id"]: p for p in parts}
        stats.clear()
        errors.clear()
        load_stats()


def _worker(path):
    from . import stl  # imported in the worker so the parent never needs numpy loaded

    return stl.process(path)


def load_stats():
    try:
        with open(STATS_FILE, encoding="utf-8") as f:
            raw = json.load(f)
    except (OSError, ValueError):
        return
    for pid, s in raw.items():
        p = by_id.get(pid)
        if p and s.get("bytes") == p["bytes"]:
            stats[pid] = s


def save_stats():
    tmp = STATS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(stats, f)
    os.replace(tmp, STATS_FILE)


def mesh_paths(pid):
    key = hashlib.sha1(("%s:%s:%d" % (MESH_VERSION, pid, by_id[pid]["bytes"])).encode()).hexdigest()
    return os.path.join(MESH_DIR, key + ".bin.gz"), os.path.join(MESH_DIR, key + ".json")


def has_mesh(pid):
    fp, mp = mesh_paths(pid)
    return os.path.exists(fp) and os.path.exists(mp)


def done_ok(pid):
    return pid in stats and has_mesh(pid)


def _done(pid, fut):
    try:
        st, data, meta = fut.result()
        fp, mp = mesh_paths(pid)
        with gzip.open(fp + ".tmp", "wb", compresslevel=6) as f:
            f.write(data)
        os.replace(fp + ".tmp", fp)
        with open(mp, "w") as f:
            json.dump(meta, f)
        with lock:
            st["bytes"] = by_id[pid]["bytes"]
            stats[pid] = st
            errors.pop(pid, None)
            save_stats()
    except BrokenProcessPool:
        pass                      # a worker died (e.g. out of memory); submit() rebuilds the pool and it is retried
    except Exception as e:  # noqa: BLE001
        with lock:
            errors[pid] = str(e)
    finally:
        with lock:
            pending.pop(pid, None)


def submit(pid):
    """Queue pid for processing (caller holds lock)."""
    if pid in pending or pid in errors or done_ok(pid):
        return
    global pool
    try:
        fut = pool.submit(_worker, os.path.join(ROOT, pid))
    except BrokenProcessPool:
        print("worker pool broke, restarting it", flush=True)
        pool = ProcessPoolExecutor(max_workers=workers)
        fut = pool.submit(_worker, os.path.join(ROOT, pid))
    pending[pid] = fut
    fut.add_done_callback(lambda f, pid=pid: _done(pid, f))


def request(ids):
    with lock:
        for pid in ids:
            if pid in by_id:
                submit(pid)


def background():
    """Build stats + previews for every part, smallest first, a few at a time."""
    todo = sorted((p for p in parts if not done_ok(p["id"])), key=lambda p: p["bytes"])
    for p in todo:
        while True:
            with lock:
                busy = len(pending)
                big_busy = any(by_id[i]["bytes"] > BIG for i in pending)
            if busy < workers and not (p["bytes"] > BIG and big_busy):
                break
            time.sleep(0.5)
        with lock:
            submit(p["id"])
    print("background: all %d parts queued" % len(todo), flush=True)


def _export_worker(out, job, root, files):
    from . import stl

    return stl.export_3mf(out, job, root, files)


def export_3mf(job):
    ids = sorted({it["id"] for p in job["plates"] for it in p["items"]})
    bad = [i for i in ids if i not in by_id]
    if bad:
        raise ValueError("unknown part " + bad[0])
    for i in ids:                       # previews give orientation (and the mesh for "preview" quality)
        if not has_mesh(i):
            request([i])
    t0 = time.time()
    while not all(has_mesh(i) for i in ids):
        if time.time() - t0 > 900:
            raise TimeoutError("预览还没生成完，稍后再试")
        if any(i in errors for i in ids):
            raise ValueError("有零件无法处理")
        time.sleep(1)
    for fn in os.listdir(EXPORT_DIR):   # keep exports for a day
        fp = os.path.join(EXPORT_DIR, fn)
        if time.time() - os.path.getmtime(fp) > 86400:
            os.remove(fp)
    key = uuid.uuid4().hex
    out = os.path.join(EXPORT_DIR, key + ".3mf")
    files = {i: mesh_paths(i) for i in ids}
    global export_pool
    used = export_pool
    try:
        info = used.submit(_export_worker, out + ".tmp", job, ROOT, files).result()
    except BrokenProcessPool:
        with lock:
            if export_pool is used:
                export_pool = ProcessPoolExecutor(max_workers=1)
        raise RuntimeError("生成 3MF 的进程意外退出（多半是内存不够）。已重启它，可以把盘分少一点再试")
    os.replace(out + ".tmp", out)
    info["key"] = key
    info["mb"] = round(os.path.getsize(out) / 1048576, 1)
    return info


def plan_path(name):
    """Map a user-given plan name to a file inside PLANS_DIR (no path tricks)."""
    name = (name or "").strip()
    safe = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", name).strip(". ")[:80]
    if not safe:
        return None
    if re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\..*)?", safe):
        safe = "_" + safe
    return os.path.join(PLANS_DIR, safe + ".json")


def list_plans():
    out = []
    for fn in os.listdir(PLANS_DIR):
        if not fn.endswith(".json"):
            continue
        fp = os.path.join(PLANS_DIR, fn)
        try:
            with open(fp, encoding="utf-8") as f:
                name = json.load(f).get("name") or fn[:-5]
            out.append({"name": name, "mtime": int(os.path.getmtime(fp))})
        except (OSError, ValueError, AttributeError):
            continue
    out.sort(key=lambda d: -d["mtime"])
    return out


def write_json(fp, obj):
    tmp = fp + ".tmp"
    with lock:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False)
        os.replace(tmp, fp)


HOSTS = {h.strip().lower() for h in os.environ.get("VAULT_HOSTS", "").split(",") if h.strip()}


def host_ok(host):
    """Accept IP addresses and local names only, so a public domain pointed at this machine (DNS rebinding) is refused."""
    name = (urlparse("//" + (host or "")).hostname or "").lower()
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        return bool(name) and ("." not in name or name.endswith((".local", ".lan", ".localhost")) or name in HOSTS)


class Handler(SimpleHTTPRequestHandler):
    def _local(self):
        """Request typed into a browser on this very machine (not the LAN, not through a proxy)."""
        name = (urlparse("//" + (self.headers.get("Host") or "")).hostname or "").lower()
        return (self.client_address[0] in ("127.0.0.1", "::1") and name in ("127.0.0.1", "localhost", "::1")
                and not self.headers.get("X-Forwarded-For"))

    def _browse(self, path):
        """List folders, so the Vault folder can be picked in the page (local use only)."""
        if locked or not self._local():
            return self._json({"error": "only on the computer running the server"}, 403)
        path = os.path.abspath(os.path.expanduser(path or "~"))
        try:
            dirs = sorted((e.name for e in os.scandir(path) if e.is_dir() and not e.name.startswith(".")), key=str.lower)
        except OSError as e:
            return self._json({"error": str(e)}, 400)
        parent = os.path.dirname(path)
        drives = [d + ":\\" for d in "ABCDEFGHIJKLMNOPQRSTUVWXYZ" if os.path.exists(d + ":\\")] if sys.platform == "win32" else []
        return self._json({"path": path, "parent": parent if parent != path else None, "drives": drives,
                           "dirs": [{"name": d, "path": os.path.join(path, d)} for d in dirs], "vault": find_vault(path)})

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=os.path.join(HERE, "web"), **kw)

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        if not any(h.lower().startswith(b"cache-control") for h in getattr(self, "_headers_buffer", [])):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > BODY_MAX:
            raise ValueError("内容太大或为空")
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def _refused(self, write=False):
        """Reply 403 and return True for requests that may come from another web site."""
        try:
            host = self.headers.get("Host")
            ok = host_ok(host)
            origin = self.headers.get("Origin")
            if ok and write and origin is not None:
                ok = urlparse(origin).netloc.lower() == host.lower()
        except ValueError:
            ok = False
        if not ok:
            self._json({"error": "请求来源不允许（用域名访问请设置 VAULT_HOSTS）"}, 403)
        return not ok

    def do_HEAD(self):
        if not self._refused():
            super().do_HEAD()

    def do_GET(self):
        if self._refused():
            return
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/api/setup":
            return self._json({"ready": bool(parts), "root": os.path.basename(os.path.normpath(ROOT)) if ROOT else "",
                               "canChoose": not locked and self._local()})
        if u.path == "/api/browse":
            return self._browse((q.get("path") or [""])[0])
        if u.path == "/api/catalog":
            return self._json({"root": os.path.basename(os.path.normpath(ROOT)), "meshVersion": MESH_VERSION, "parts": parts})
        if u.path == "/api/progress":
            with lock:
                done = sum(1 for p in parts if done_ok(p["id"]))
                run = [by_id[i]["name"] for i, f in pending.items() if f.running()]
                return self._json({"done": done, "total": len(parts), "errors": len(errors), "running": run, "prebuild": prebuild})
        if u.path == "/api/stats":
            ids = q.get("id", [])
            request(ids)
            with lock:
                return self._json(
                    {
                        "stats": {i: stats[i] for i in ids if i in stats},
                        "pending": [i for i in ids if i in pending],
                        "errors": {i: errors[i] for i in ids if i in errors},
                    }
                )
        if u.path == "/api/mesh":
            return self._mesh((q.get("id") or [""])[0])
        if u.path == "/api/3mf":
            key = (q.get("f") or [""])[0]
            if not re.fullmatch(r"[0-9a-f]{32}", key):
                return self._json({"error": "bad id"}, 400)
            fp = os.path.join(EXPORT_DIR, key + ".3mf")
            if not os.path.exists(fp):
                return self._json({"error": "文件已过期，请重新导出"}, 404)
            name = re.sub(r'[\\/:*?"<>|]', "_", (q.get("name") or ["vault"])[0])[:80] or "vault"
            self.send_response(200)
            self.send_header("Content-Type", "model/3mf")
            self.send_header("Content-Length", str(os.path.getsize(fp)))
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''%s" % quote(name + ".3mf"))
            self.end_headers()
            with open(fp, "rb") as f:
                try:
                    shutil.copyfileobj(f, self.wfile, 1024 * 1024)
                except (BrokenPipeError, ConnectionResetError):
                    pass
            return
        if u.path == "/api/stl":
            return self._stl((q.get("id") or [""])[0], bool(q.get("dl")))
        if u.path == "/api/plans":
            name = (q.get("name") or [None])[0]
            if name is None:
                return self._json({"plans": list_plans()})
            fp = plan_path(name)
            if not fp or not os.path.exists(fp):
                return self._json({"error": "没有这个方案"}, 404)
            with open(fp, encoding="utf-8") as f:
                return self._json(json.load(f))
        if u.path == "/api/filaments":
            try:
                with open(FILAMENTS_FILE, encoding="utf-8") as f:
                    return self._json(json.load(f))
            except (OSError, ValueError):
                return self._json({"filaments": None})
        return super().do_GET()

    def _mesh(self, pid):
        if pid not in by_id:
            return self._json({"error": "unknown part"}, 404)
        if not has_mesh(pid):
            request([pid])
            with lock:
                if pid in errors:
                    return self._json({"error": errors[pid]}, 500)
            return self._json({"pending": True}, 202)
        fp, mp = mesh_paths(pid)
        with open(mp) as f:
            meta = f.read()
        with open(fp, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Meta", meta)
        self.send_header("Cache-Control", "private, max-age=86400")
        self.end_headers()
        self.wfile.write(data)

    def _stl(self, pid, download):
        if pid not in by_id:
            return self._json({"error": "unknown part"}, 404)
        fp = os.path.join(ROOT, pid)
        size = os.path.getsize(fp)
        self.send_response(200)
        self.send_header("Content-Type", "model/stl")
        self.send_header("Content-Length", str(size))
        fn = os.path.basename(pid)
        disp = "attachment" if download else "inline"
        self.send_header("Content-Disposition", "%s; filename*=UTF-8''%s" % (disp, quote(fn)))
        self.send_header("Cache-Control", "private, max-age=86400")
        self.end_headers()
        with open(fp, "rb") as f:
            try:
                shutil.copyfileobj(f, self.wfile, 1024 * 1024)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def do_POST(self):
        if self._refused(write=True):
            return
        u = urlparse(self.path)
        # a cross-site page can post text/plain without asking; application/json needs a preflight we never grant
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            return self._json({"error": "只接受 application/json"}, 415)
        try:
            body = self._body()
        except ValueError as e:
            return self._json({"error": str(e) or "不是有效的 JSON"}, 400)
        if u.path == "/api/setup":
            if locked or not self._local():
                return self._json({"error": "only on the computer running the server"}, 403)
            path = find_vault(os.path.abspath(os.path.expanduser(str(body.get("path") or "")))) if isinstance(body, dict) else None
            if not path:
                return self._json({"error": "no Vault folder there"}, 400)
            set_root(path)
            write_json(CONFIG_FILE, {"vault": path})
            return self._json({"ok": True, "parts": len(parts)})
        if u.path == "/api/plans":
            if not isinstance(body, dict) or body.get("v") != 2:
                return self._json({"error": "方案版本不对"}, 400)
            fp = plan_path(body.get("name"))
            if not fp:
                return self._json({"error": "请先给方案起个名字"}, 400)
            body["savedAt"] = int(time.time())
            write_json(fp, body)
            return self._json({"ok": True, "name": body.get("name")})
        if u.path == "/api/3mf":
            try:
                if not isinstance(body, dict) or not isinstance(body.get("plates"), list) or not body["plates"]:
                    raise ValueError("没有要导出的盘")
                return self._json(export_3mf(body))
            except Exception as e:  # noqa: BLE001
                return self._json({"error": str(e)}, 500)
        if u.path == "/api/filaments":
            if not isinstance(body, dict) or not isinstance(body.get("filaments"), list):
                return self._json({"error": "格式不对"}, 400)
            write_json(FILAMENTS_FILE, {"filaments": body["filaments"], "savedAt": int(time.time())})
            return self._json({"ok": True})
        return self._json({"error": "not found"}, 404)

    def do_DELETE(self):
        if self._refused(write=True):
            return
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path != "/api/plans":
            return self._json({"error": "not found"}, 404)
        fp = plan_path((q.get("name") or [""])[0])
        if not fp or not os.path.exists(fp):
            return self._json({"error": "没有这个方案"}, 404)
        os.remove(fp)
        return self._json({"ok": True})


def lan_ips():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        return [ip]
    except OSError:
        return ["<this-computer>"]


def main(argv=None):
    global pool, export_pool, workers, locked, prebuild
    ap = argparse.ArgumentParser(prog="vault-planner", description="Unofficial planner for the USSA Vault storage system. "
                                 "You need your own copy of the Vault files.")
    ap.add_argument("--vault", default=os.environ.get("VAULT_ROOT"), help="folder with the Vault STLs (default: choose it in the page)")
    ap.add_argument("--data", default=os.environ.get("VAULT_DATA") or user_dir("data"), help="saved plans and filaments")
    ap.add_argument("--cache", default=os.environ.get("VAULT_CACHE") or user_dir("cache"), help="previews (safe to delete)")
    ap.add_argument("--host", default="127.0.0.1", help="0.0.0.0 = reachable from the LAN")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--workers", type=int, default=max(1, min(3, (os.cpu_count() or 2) - 1)))
    ap.add_argument("--prebuild", action="store_true", help="build every preview at start (for an always-on server)")
    ap.add_argument("--no-browser", action="store_true", help="do not open the web page")
    a = ap.parse_args(argv)
    workers = max(1, a.workers)
    init_dirs(a.cache, a.data)
    prebuild = a.prebuild

    if a.vault:
        path = find_vault(os.path.abspath(os.path.expanduser(a.vault)))
        if not path:
            ap.error("no Vault folder (with DRAWERS / SUSTAINERS inside) at %s" % a.vault)
        locked = True
        set_root(path)
    else:
        try:
            with open(CONFIG_FILE, encoding="utf-8") as f:
                saved = find_vault(json.load(f)["vault"])
        except (OSError, ValueError, KeyError, TypeError):
            saved = None
        if saved:
            set_root(saved)

    try:
        srv = ThreadingHTTPServer((a.host, a.port), Handler)
    except OSError as e:
        ap.error("cannot listen on %s:%d (%s); try --port" % (a.host, a.port, e))
    pool = ProcessPoolExecutor(max_workers=workers)
    export_pool = ProcessPoolExecutor(max_workers=1)
    if parts:
        ready = sum(1 for p in parts if done_ok(p["id"]))
        print("Vault planner: %s, %d parts, %d previews ready" % (ROOT, len(parts), ready), flush=True)
    else:
        print("Vault planner: choose your Vault folder in the web page", flush=True)
    if a.prebuild and parts:
        threading.Thread(target=background, daemon=True).start()
    docker = os.path.exists("/.dockerenv")
    if docker:
        print("Listening on container port %d" % a.port, flush=True)
    else:
        urls = ["http://%s:%d/" % (h, a.port) for h in (lan_ips() if a.host in ("0.0.0.0", "") else [a.host])]
        print("Open " + "  ".join(urls), flush=True)
        if not a.no_browser:
            threading.Timer(0.5, webbrowser.open, ("http://127.0.0.1:%d/" % a.port,)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
