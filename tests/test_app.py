import json
import os
import re
import threading
import urllib.error
import urllib.request
import zipfile
from http.server import ThreadingHTTPServer

import pytest

from fake_vault import make
from vault_planner import catalog, server, stl

WEB = os.path.join(os.path.dirname(server.__file__), "web")


@pytest.fixture()
def vault(tmp_path):
    return make(str(tmp_path / "vault-planner" / "My Vault"))   # a parent called like the app must not hide parts


def test_catalog(vault):
    parts = catalog.scan(vault)
    assert len(parts) == 17
    assert all("\\" not in p["id"] for p in parts)
    module = next(p for p in parts if p["name"] == "M5 Module 1F")
    assert (module["source"], module["family"], module["n"], module["kind"], module["floors"]) == ("drawer", "M", 5, "module", 1)


def test_find_vault(vault, tmp_path):
    assert server.find_vault(vault) == vault
    assert server.find_vault(os.path.dirname(vault)) == vault      # the folder above the unzipped one
    assert server.find_vault(str(tmp_path / "nothing")) is None


def test_host_check():
    for ok in ("127.0.0.1:8765", "192.168.1.5:8765", "[::1]:8765", "localhost", "nas:8765", "nas.local"):
        assert server.host_ok(ok), ok
    for bad in ("evil.example", "a.b.com:8765", ""):
        assert not server.host_ok(bad), bad


def test_http_and_export(vault, tmp_path):
    server.init_dirs(str(tmp_path / "cache"), str(tmp_path / "data"))
    server.set_root(vault)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d" % srv.server_address[1]

    def status(path, data=None, **headers):
        req = urllib.request.Request(base + path, data=data, headers={k.replace("_", "-"): v for k, v in headers.items()})
        try:
            return urllib.request.urlopen(req).status
        except urllib.error.HTTPError as e:
            return e.code

    try:
        assert status("/api/catalog") == 200
        assert status("/") == 200 and status("/en.js") == 200
        body = json.dumps({"filaments": []}).encode()
        assert status("/api/filaments", body, Content_Type="text/plain") == 415
        assert status("/api/filaments", body, Content_Type="application/json", Origin="http://evil.example") == 403
        assert status("/api/plans", Host="evil.example") == 403
        assert status("/api/filaments", body, Content_Type="application/json") == 200
    finally:
        srv.shutdown()
        srv.server_close()

    pid = next(p["id"] for p in server.parts if p["name"] == "Runner Stopper")
    st_, data, meta = stl.process(os.path.join(vault, pid))
    assert meta["nv"] == 8 and meta["nf"] == 12
    import gzip
    fp, mp = server.mesh_paths(pid)
    with gzip.open(fp, "wb") as f:
        f.write(data)
    with open(mp, "w") as f:
        json.dump(meta, f)
    out = str(tmp_path / "t.3mf")
    job = {"bed": [256, 256, 256], "printer": "A1", "filaments": [{"hex": "#ff6a13", "material": "PETG"}],
           "plates": [{"name": "1", "fil": 0, "items": [{"id": pid, "name": "Runner Stopper", "cx": 128, "cy": 128, "rot": 0, "brim": 5, "gap": 0}]}]}
    stl.export_3mf(out, job, vault, {pid: (fp, mp)})
    with zipfile.ZipFile(out) as z:
        cfg = json.loads(z.read("Metadata/project_settings.config"))
        assert cfg["textured_plate_temp"] == ["80"] and cfg["sparse_infill_pattern"] == "gyroid"
        assert 'brim_object_gap" value="0"' in z.read("Metadata/model_settings.config").decode()

    stl.export_3mf(out, dict(job, printer="K1"), vault, {pid: (fp, mp)})      # not a Bambu printer
    with zipfile.ZipFile(out) as z:
        assert "Metadata/project_settings.config" not in z.namelist()


def test_every_chinese_string_has_english():
    """Catches new UI text added without a translation (same simple rule the keys were made with)."""
    with open(os.path.join(WEB, "en.js"), encoding="utf-8") as f:
        src = f.read()
    keys = {json.loads(m) for m in re.findall(r'^  ("(?:[^"\\]|\\.)*"): ', src, re.M)}
    missing = []
    for name in ("app.js", "plate.js", "manual.js", "setup.js", "filament.js", "dividers.js", "inside.js", "printers.js", "local/boot.js", "local/backend.js"):
        with open(os.path.join(WEB, name), encoding="utf-8") as f:
            code = f.read()
        for quoted in re.findall(r"_?\bt\('((?:[^'\\]|\\.)*)'\)", code):
            if re.search(r"[\u4e00-\u9fff]", quoted) and quoted not in keys:
                missing.append(quoted)
    assert not missing
