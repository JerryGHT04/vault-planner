"""Scan the Vault_USSA folder and build a parts catalog from file paths alone.

No STL is opened here, so the scan is instant even on the NAS. Geometry
(bounding box, volume) is computed lazily by stl.py and cached.
"""
import os
import re

FAMILY_RE = re.compile(r"^\d+\.\s*(S|M|L²|L|XL²|XL)\s+Families$")
FAMILY_KEY = {"S": "S", "M": "M", "L": "L", "L²": "L2", "XL": "XL", "XL²": "XL2"}
WIDTH_RE = re.compile(r"^(S|M|L|XL)(\d)(²?)$")
FLOORS_RE = re.compile(r"(?<![0-9])([124])\s*F(?![a-z])", re.I)
KIND_BY_FOLDER = {
    "Boxes": "box",
    "Gridfinity Baseplate": "baseplate",
    "Modules": "module",
    "Roofs": "roof",
    "Roof": "roof",
    "Facades": "facade",
}


APP_DIR = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))


def _clean(stem):
    return re.sub(r"\s+", " ", stem).strip()


def _classify(parts):
    """parts: path components below the vault root, last one is the file name."""
    stem = _clean(os.path.splitext(parts[-1])[0])
    top = parts[0]
    d = {"name": stem}
    if top.endswith("DRAWERS"):
        d["source"] = "drawer"
    elif top.endswith("SUSTAINERS"):
        d["source"] = "sustainer"
    else:
        d["source"] = "root"
    d["family"] = None
    d["n"] = None
    d["kind"] = "other"
    for p in parts[1:-1]:
        m = FAMILY_RE.match(p)
        if m:
            d["family"] = FAMILY_KEY[m.group(1)]
            continue
        m = WIDTH_RE.match(p)
        if m:
            d["n"] = int(m.group(2))
            if m.group(3):
                d["family"] = d["family"] or FAMILY_KEY[m.group(1) + "²"]
            continue
        if p in KIND_BY_FOLDER:
            d["kind"] = KIND_BY_FOLDER[p]
    if len(parts) >= 3 and parts[1].startswith("07."):
        d["source"] = "universal"
        d["family"] = None
        sub = parts[2] if len(parts) > 3 else ""
        d["kind"] = "universal"
        d["group"] = _clean(sub) or _clean(os.path.splitext(parts[-1])[0])
    # sustainer accessories (hinges, locks, rods, dividers, baseplates…) shared by all sizes
    if d["source"] == "sustainer" and len(parts) >= 3 and parts[1].startswith("05.") and "Universal" in parts[1]:
        d["source"] = "suni"
        d["family"] = None
        d["n"] = None
        d["kind"] = "universal"
        d["group"] = _clean(parts[2]) if len(parts) > 3 else stem
    # modifications: base + wheels, feet, backbones, handles, pegboard and wall mounts
    if top.endswith("MODIFICATIONS"):
        d["source"] = "mod"
        d["family"] = None
        d["n"] = None
        d["kind"] = "mod"
        d["group"] = _clean(parts[1]) if len(parts) > 2 else stem
    # large XL / XL² folders keep Module/Box directly under the width folder
    if d["kind"] == "other" and "Module" in stem:
        d["kind"] = "module"
    if d["kind"] == "other" and "Facade" in stem:
        d["kind"] = "facade"
    f = FLOORS_RE.search(stem)
    d["floors"] = int(f.group(1)) if f and d["kind"] in ("box", "module", "facade") else None
    # variant = what is left after family/width/floors tokens are removed
    v = stem
    v = re.sub(r"\b(S|M|L|XL)\d²?\b", "", v)
    v = FLOORS_RE.sub("", v)
    v = re.sub(r"\b(Box|Module|Facade|Baseplate_?|Roof)\b", "", v, flags=re.I)
    d["variant"] = _clean(v.replace("_", " ").replace("'", ""))
    return d


def scan(root):
    parts_out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if os.path.realpath(os.path.join(dirpath, d)) != APP_DIR)
        for fn in sorted(filenames):
            if not fn.lower().endswith(".stl"):
                continue
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, root)
            d = _classify(rel.split(os.sep))
            d["id"] = rel.replace(os.sep, "/")   # the web app and saved plans rely on "/" on every OS
            try:
                d["bytes"] = os.path.getsize(full)
            except OSError:
                d["bytes"] = 0
            parts_out.append(d)
    return parts_out


if __name__ == "__main__":
    import json
    import sys

    root = sys.argv[1]
    cat = scan(root)
    print(len(cat), "parts")
    from collections import Counter

    print(Counter((p["source"], p["kind"]) for p in cat))
    json.dump(cat, sys.stdout if len(sys.argv) > 2 else open(os.devnull, "w"), ensure_ascii=False)
