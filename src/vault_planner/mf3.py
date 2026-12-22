"""Write a multi-plate 3MF for Bambu Studio / OrcaSlicer.

Plates follow Bambu Studio's layout: plate i sits at
  x = col * bed_x * 1.2,  y = -row * bed_y * 1.2,  cols = ceil-ish sqrt(n)
and Metadata/model_settings.config lists which object instances belong to which plate
and which filament (extruder) each object uses.
"""
import io
import json
import math
import zipfile
from xml.sax.saxutils import quoteattr

import numpy as np

GAP = 1.0 / 5.0


def plate_cols(n):
    v = math.sqrt(n)
    r = round(v)
    return int(r + 1 if v > r else r) or 1


def _mesh_xml(zf_stream, verts, faces):
    w = zf_stream.write
    w(b"<mesh><vertices>\n")
    buf = io.BytesIO()
    for i in range(0, len(verts), 200000):
        np.savetxt(buf, verts[i:i + 200000], fmt='<vertex x="%.4f" y="%.4f" z="%.4f"/>')
        w(buf.getvalue()); buf.seek(0); buf.truncate()
    w(b"</vertices><triangles>\n")
    for i in range(0, len(faces), 200000):
        np.savetxt(buf, faces[i:i + 200000], fmt='<triangle v1="%d" v2="%d" v3="%d"/>')
        w(buf.getvalue()); buf.seek(0); buf.truncate()
    w(b"</triangles></mesh>\n")


PRESETS = {   # printer key -> (printer preset, process preset suffix)
    "A1": ("Bambu Lab A1 0.4 nozzle", "@BBL A1"),
    "A1mini": ("Bambu Lab A1 mini 0.4 nozzle", "@BBL A1M"),
    "P1S": ("Bambu Lab P1S 0.4 nozzle", "@BBL X1C"),
    "H2D": ("Bambu Lab H2D 0.4 nozzle", "@BBL H2D"),
}
BAMBU_FIL = {"PLA": "Bambu PLA Basic", "PLA Matte": "Bambu PLA Matte", "PLA Silk": "Bambu PLA Silk", "PETG": "Bambu PETG Basic",
             "PLA-CF": "Bambu PLA-CF", "TPU": "Generic TPU", "ABS": "Generic ABS", "ASA": "Generic ASA"}


def write(out_path, plates, mesh_for, bed, filaments, title="Vault", printer="A1", process="0.20mm Standard", safe=True):
    """plates: [{name, fil (index into filaments or None), items:[{id, name, cx, cy, rot(deg)}]}]
    mesh_for(id) -> (verts float32 (n,3) with min corner at 0, faces int (m,3), dims [x,y,z])
    filaments: [{name, hex, material}] -> extruder 1..n"""
    n = len(plates)
    cols = plate_cols(n)
    # one 3MF object per (part, filament); placed as several instances
    # one 3MF object per placed part (shared instances across plates made Bambu Studio drop plate membership)
    objs = {}
    for pi, p in enumerate(plates):
        for k, it in enumerate(p["items"]):
            objs[(pi, k)] = {"oid": len(objs) + 1, "pid": it["id"], "name": it["name"], "fil": p.get("fil"), "inst": 0,
                             "brim": float(it.get("brim") or 0), "gap": it.get("gap")}
    cache = {}
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=3, allowZip64=True) as zf:
        zf.writestr("[Content_Types].xml",
                    '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
                    '<Default Extension="config" ContentType="text/xml"/></Types>')
        zf.writestr("_rels/.rels",
                    '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                    '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
        build = []
        plate_cfg = []
        ident = 1000
        with zf.open("3D/3dmodel.model", "w", force_zip64=True) as m:
            m.write(('<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" '
                     'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n'
                     '<metadata name="Title">%s</metadata>\n<metadata name="Application">BambuStudio-02.09.02.65</metadata>\n<metadata name="BambuStudio:3mfVersion">1</metadata>\n<resources>\n'
                     % title.replace("<", "").replace("&", "")).encode("utf-8"))
            for o in objs.values():
                pid = o["pid"]
                if pid not in cache:
                    cache.clear()
                    cache[pid] = mesh_for(pid)
                verts, faces, dims = cache[pid]
                v = np.asarray(verts, np.float64).copy()
                v[:, 0] -= dims[0] / 2.0          # centre the footprint so a Z rotation turns it in place
                v[:, 1] -= dims[1] / 2.0
                m.write(('<object id="%d" type="model" name=%s>\n' % (o["oid"], quoteattr(o["name"]))).encode("utf-8"))
                _mesh_xml(m, v, np.asarray(faces))
                m.write(b"</object>\n")
            m.write(b"</resources>\n<build>\n")
            for pi, p in enumerate(plates):
                ox = (pi % cols) * bed[0] * (1 + GAP)
                oy = -(pi // cols) * bed[1] * (1 + GAP)
                insts = []
                for k, it in enumerate(p["items"]):
                    o = objs[(pi, k)]
                    a = math.radians(it.get("rot") or 0)
                    c, s = math.cos(a), math.sin(a)
                    tr = "%.6f %.6f 0 %.6f %.6f 0 0 0 1 %.4f %.4f 0" % (c, s, -s, c, ox + it["cx"], oy + it["cy"])
                    m.write(('<item objectid="%d" transform="%s" printable="1"/>\n' % (o["oid"], tr)).encode())
                    ident += 1
                    insts.append((o["oid"], o["inst"], ident))
                    o["inst"] += 1
                plate_cfg.append((pi + 1, p.get("name") or "", insts))
            m.write(b"</build>\n</model>\n")
        # Bambu Studio / Orca: objects, filaments, plates
        x = ['<?xml version="1.0" encoding="UTF-8"?>\n<config>']
        for o in objs.values():
            fil = o["fil"]
            ext = (fil + 1) if fil is not None else 1
            # parts printed standing get an outer brim (object-level setting in Bambu Studio / Orca)
            brim = ('    <metadata key="brim_type" value="outer_only"/>\n    <metadata key="brim_width" value="%g"/>\n' % o["brim"]) if o["brim"] > 0 else ""
            if brim and o["gap"] is not None:      # small parts: brim touching the part, or they break free inside it
                brim += '    <metadata key="brim_object_gap" value="%g"/>\n' % float(o["gap"])
            # supports only where the designer asks for them, and only growing from the plate (never on the part)
            if "turn on support" in o["name"].lower():
                brim += ('    <metadata key="enable_support" value="1"/>\n    <metadata key="support_type" value="tree(auto)"/>\n'
                         '    <metadata key="support_on_build_plate_only" value="1"/>\n'
                         # PETG welds to its own supports: wider gap, denser interface so the underside stays flat
                         '    <metadata key="support_top_z_distance" value="0.3"/>\n    <metadata key="support_bottom_z_distance" value="0.3"/>\n'
                         '    <metadata key="support_interface_spacing" value="0.3"/>\n')
            else:
                brim += '    <metadata key="enable_support" value="0"/>\n'
            x.append('  <object id="%d">\n    <metadata key="name" value=%s/>\n    <metadata key="extruder" value="%d"/>\n%s'
                     '    <part id="1" subtype="normal_part">\n      <metadata key="name" value=%s/>\n'
                     '      <metadata key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>\n    </part>\n  </object>'
                     % (o["oid"], quoteattr(o["name"]), ext, brim, quoteattr(o["name"])))
        for pid_, name, insts in plate_cfg:
            x.append('  <plate>\n    <metadata key="plater_id" value="%d"/>\n    <metadata key="plater_name" value=%s/>\n    <metadata key="locked" value="false"/>'
                     % (pid_, quoteattr(name)))
            for oid, iid, ide in insts:
                x.append('    <model_instance>\n      <metadata key="object_id" value="%d"/>\n      <metadata key="instance_id" value="%d"/>\n'
                         '      <metadata key="identify_id" value="%d"/>\n    </model_instance>' % (oid, iid, ide))
            x.append("  </plate>")
        x.append("</config>\n")
        zf.writestr("Metadata/model_settings.config", "\n".join(x))
        fils = filaments or [{"hex": "#9aa4b5", "material": "PLA"}]
        if printer not in PRESETS:      # not a Bambu printer: the slicer keeps its own printer, filament and process settings
            return {"plates": n, "objects": len(objs)}
        pr, suf = PRESETS[printer]
        mats = [(f.get("material") or "PETG") for f in fils]
        cfg = {
            "filament_colour": [f.get("hex", "#9aa4b5").upper() for f in fils],
            "filament_type": [m.split()[0].replace("-CF", "") for m in mats],
            "filament_settings_id": ["%s %s" % (BAMBU_FIL.get(m, "Generic PETG"), suf) for m in mats],
            "printer_settings_id": pr,
            "print_settings_id": "%s %s" % (process, suf),
            "layer_height": "0.2",
        }
        if safe:
            # against failed prints: gentle moves (the A1 bed shakes tall parts loose), slow first layer, and an infill
            # whose lines never cross (grid crossings pile up and the nozzle knocks small parts off)
            proc = {"default_acceleration": ["2000"], "outer_wall_acceleration": ["2000"], "inner_wall_acceleration": ["2000"],
                    "top_surface_acceleration": ["2000"], "travel_acceleration": ["3000"], "initial_layer_speed": ["30"],
                    "initial_layer_infill_speed": ["60"], "sparse_infill_pattern": "gyroid"}
            cfg.update(proc)
            fil_keys = ""
            if all(m.startswith("PETG") for m in mats):   # hotter plate: PETG corners lift and small parts let go at 70
                for k in ("textured_plate_temp", "textured_plate_temp_initial_layer"):
                    cfg[k] = ["80"] * len(mats)
                fil_keys = "textured_plate_temp;textured_plate_temp_initial_layer"
            # Bambu Studio only keeps values listed here as changed from the preset: process, each filament, printer
            cfg["different_settings_to_system"] = [";".join(proc)] + [fil_keys] * len(fils) + [""]
        zf.writestr("Metadata/project_settings.config", json.dumps(cfg, indent=1))
    return {"plates": n, "objects": len(objs)}
