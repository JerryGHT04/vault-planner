"""Write a tiny synthetic folder with the naming of a Vault download: plain boxes, no real geometry."""
import os
import struct

FACES = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)]


def box_stl(path, w, d, h):
    v = [(0, 0, 0), (w, 0, 0), (w, d, 0), (0, d, 0), (0, 0, h), (w, 0, h), (w, d, h), (0, d, h)]
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"\0" * 80 + struct.pack("<I", len(FACES)))
        for tri in FACES:
            f.write(struct.pack("<12fH", 0, 0, 0, *[c for i in tri for c in v[i]], 0))


M5 = "01. DRAWERS/02. M Families/M5/"
UNI = "01. DRAWERS/07. Universal/"
PARTS = {
    M5 + "Modules/M5 Module 1F.stl": (254, 57, 230),
    M5 + "Boxes/M5 Box 1F.stl": (220, 228, 37),
    M5 + "Gridfinity Baseplate/M5 Baseplate.stl": (214, 218, 4),
    M5 + "Roofs/M5 Grid Roof.stl": (254, 230, 9),
    "01. DRAWERS/02. M Families/Facades/M1F (Turn On Supports).stl": (254, 47, 10),
    UNI + "Runners/x5 Runner Guides.stl": (57, 227, 9),
    UNI + "Runners/x5 Runner Slides.stl": (40, 202, 9),
    UNI + "Runners/Runner Stopper.stl": (8, 18, 8),
    UNI + "Geared Rails/M Rails.stl": (166, 13, 4),
    UNI + "Springs.stl": (48, 76, 5),
    UNI + "Latch.stl": (97, 75, 5),
    UNI + "Label.stl": (48, 21, 2),
    UNI + "Facade Cap.stl": (10, 10, 4),
    UNI + "Top Handle (Turn On Supports).stl": (51, 37, 126),
    UNI + "Key (Turn On Supports).stl": (45, 37, 33),
    UNI + "Key Cap.stl": (38, 13, 12),
    "02. SUSTAINERS/02. M Families/M5/Modules/M5 1F Module.stl": (254, 51, 230),
}


def make(root):
    for rel, dims in PARTS.items():
        box_stl(os.path.join(root, *rel.split("/")), *dims)
    return root


if __name__ == "__main__":
    import sys

    print(make(sys.argv[1]))
