#!/usr/bin/env python3
"""Build the browser-only version into dist/: static files for any web host (GitHub Pages, ...)."""
import os
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "src", "vault_planner", "web")


def build(out=os.path.join(ROOT, "dist")):
    shutil.rmtree(out, ignore_errors=True)
    shutil.copytree(WEB, out)
    index = os.path.join(out, "index.html")
    with open(index, encoding="utf-8") as f:
        html = f.read()
    old = '<script type="module" src="app.js"></script>'
    assert old in html, "index.html changed; update build_web.py"
    with open(index, "w", encoding="utf-8") as f:
        f.write(html.replace(old, '<script type="module" src="local/boot.js"></script>'))
    for name in ("LICENSE", "THIRD_PARTY.md"):
        shutil.copy(os.path.join(ROOT, name), out)
    open(os.path.join(out, ".nojekyll"), "w").close()
    return out


if __name__ == "__main__":
    print(build())
