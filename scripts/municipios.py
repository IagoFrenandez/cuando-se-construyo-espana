"""
Límites municipales de España (código INE + nombre), del paquete es-atlas
(IGN, TopoJSON). Se descarga una vez a scripts/municipios_es.topo.json.

    load_municipios() -> [{"ine", "name", "geometry", "bbox"}]
"""
import json
import os
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
TOPO_URL = "https://cdn.jsdelivr.net/npm/es-atlas@0.6.0/es/municipalities.json"
TOPO_PATH = os.path.join(HERE, "municipios_es.topo.json")


def _load_topo():
    if not os.path.exists(TOPO_PATH):
        data = urllib.request.urlopen(TOPO_URL, timeout=120).read()
        with open(TOPO_PATH, "wb") as fh:
            fh.write(data)
    with open(TOPO_PATH, encoding="utf-8") as fh:
        return json.load(fh)


def _decode_arcs(topo):
    sx, sy = topo["transform"]["scale"]
    tx, ty = topo["transform"]["translate"]
    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append([round(x * sx + tx, 5), round(y * sy + ty, 5)])
        arcs.append(pts)
    return arcs


def _ring(idx_list, arcs):
    out = []
    for i in idx_list:
        pts = arcs[i] if i >= 0 else arcs[~i][::-1]
        out.extend(pts if not out else pts[1:])
    return out


def load_municipios():
    topo = _load_topo()
    arcs = _decode_arcs(topo)
    out = []
    for g in topo["objects"]["municipalities"]["geometries"]:
        if g["type"] == "Polygon":
            geom = {"type": "Polygon", "coordinates": [_ring(r, arcs) for r in g["arcs"]]}
            outer = [geom["coordinates"][0]]
        elif g["type"] == "MultiPolygon":
            geom = {"type": "MultiPolygon",
                    "coordinates": [[_ring(r, arcs) for r in poly] for poly in g["arcs"]]}
            outer = [p[0] for p in geom["coordinates"]]
        else:
            continue
        xs = [p[0] for r in outer for p in r]
        ys = [p[1] for r in outer for p in r]
        out.append({"ine": g["id"], "name": g["properties"]["name"], "geometry": geom,
                    "bbox": (min(xs), min(ys), max(xs), max(ys))})
    return out
