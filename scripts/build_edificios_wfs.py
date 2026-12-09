"""
Detalle edificio a edificio para los municipios que el Catastro NO publica
en la descarga masiva ATOM (Vigo, Baiona, Gondomar, Nigrán). Los saca del
servicio WFS de Edificios, que sólo admite cuadrados de ~1 km por
petición, así que recorre una cuadrícula de 1 km sobre cada municipio.

Uso:
    python scripts/build_edificios_wfs.py [--ine 36057,36003,36021,36035] [--workers 2]

Es lento (horas: el WFS tarda hasta ~2 min por cuadrado urbano). Cada
cuadrado descargado se guarda en scripts/.cache_wfs/, así que si se corta
basta con relanzarlo y sigue donde iba.

Reutiliza el parser y la proyección de build_edificios.py.
"""
import argparse
import importlib.util
import json
import math
import os
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("be", os.path.join(HERE, "build_edificios.py"))
be = importlib.util.module_from_spec(spec)
spec.loader.exec_module(be)

SITE = be.SITE
OUT_DIR = be.OUT_DIR
CACHE_DIR = os.path.join(HERE, ".cache_wfs")
CELL = 1000  # metros; 2 km ya da "Area of extension out of limits"
WFS = ("https://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx?service=wfs&version=2&request=getfeature"
       "&srsname=EPSG::25829&typenames=BU:Building&bbox={},{},{},{}")
DEFAULT_INE = "36057,36003,36021,36035"


def lonlat_to_utm29(lon, lat):
    """UTM directa (Snyder), GRS80, huso 29N."""
    a, e2, ep2, k0 = be.A, be.E2, be.EP2, be.K0
    phi = math.radians(lat)
    s, c, t = math.sin(phi), math.cos(phi), math.tan(phi)
    N = a / math.sqrt(1 - e2 * s * s)
    T = t * t
    C = ep2 * c * c
    A_ = (math.radians(lon) - be.LON0) * c
    e4, e6 = e2 * e2, e2 * e2 * e2
    M = a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi
             - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * math.sin(2 * phi)
             + (15 * e4 / 256 + 45 * e6 / 1024) * math.sin(4 * phi)
             - (35 * e6 / 3072) * math.sin(6 * phi))
    x = k0 * N * (A_ + (1 - T + C) * A_ ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A_ ** 5 / 120) + 500000
    y = k0 * (M + N * t * (A_ * A_ / 2 + (5 - T + 9 * C + 4 * C * C) * A_ ** 4 / 24
                           + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A_ ** 6 / 720))
    return x, y


def polys_of(geom):
    return [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]


def cell_touches(cx, cy, geoms_utm):
    """¿El cuadrado [cx,cx+CELL]x[cy,cy+CELL] toca alguno de los municipios?"""
    pts = [(cx + dx * CELL / 4, cy + dy * CELL / 4) for dx in range(5) for dy in range(5)]
    for rings in geoms_utm:
        outer = rings[0]
        if any(be.point_in_ring(p, outer) for p in pts):
            return True
        if any(cx <= x <= cx + CELL and cy <= y <= cy + CELL for x, y in outer):
            return True
    return False


MIN_CELL = 250  # tamaño mínimo al subdividir


def fetch_one(cx, cy, size):
    """Descarga un cuadrado. Devuelve (gml, desde_cache). '' = sin edificios."""
    path = os.path.join(CACHE_DIR, f"{cx}_{cy}.gml" if size == CELL else f"{cx}_{cy}_{size}.gml")
    if os.path.exists(path):
        with open(path, encoding="iso-8859-1") as fh:
            return fh.read(), True
    url = WFS.format(cx, cy, cx + size, cy + size)
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": be.UA})
            with urllib.request.urlopen(req, timeout=600) as r:
                txt = r.read().decode("iso-8859-1")
            exc = re.search(r"<ExceptionText><!\[CDATA\[(.*?)\]\]>", txt)
            if exc and "No records" in exc.group(1):
                txt = ""  # cuadrado vacío: no es un error
            elif exc:
                raise IOError("WFS: " + exc.group(1))
            elif "FeatureCollection" not in txt[:3000]:
                raise IOError("respuesta inesperada")
            tmp = path + ".part"
            with open(tmp, "w", encoding="iso-8859-1") as fh:
                fh.write(txt)
            os.replace(tmp, path)
            return txt, False
        except Exception as e:
            last = e
            time.sleep(10 * (attempt + 1))
    raise last


LOST = []  # trozos mínimos que el servidor no ha querido dar


def fetch_cell(cx, cy, size=CELL):
    """Si el servidor falla con un cuadrado (zonas muy densas del centro de
    Vigo dan HTTP 500/404), lo parte en 4 y lo intenta por partes. Si un
    trozo mínimo sigue fallando, se apunta en LOST y se sigue con el resto."""
    try:
        return fetch_one(cx, cy, size)
    except Exception as e:
        half = size // 2
        if half < MIN_CELL:
            if size == CELL:
                raise
            LOST.append((cx, cy, size, repr(e)))
            return "", False
        parts, all_cached = [], True
        for dx in (0, half):
            for dy in (0, half):
                txt, cached = fetch_cell(cx + dx, cy + dy, half)
                parts.append(txt)
                all_cached &= cached
        return "\n".join(parts), all_cached


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--ine", default=DEFAULT_INE)
    ap.add_argument("--workers", type=int, default=2)
    args = ap.parse_args()
    os.makedirs(CACHE_DIR, exist_ok=True)

    with open(os.path.join(SITE, "galicia_overview.geojson"), encoding="utf-8") as fh:
        overview = {f["properties"]["ine"]: f for f in json.load(fh)["features"]}
    targets = args.ine.split(",")
    geoms_ll = {ine: overview[ine]["geometry"] for ine in targets}
    geoms_utm = [[[lonlat_to_utm29(x, y) for x, y in ring] for ring in poly]
                 for ine in targets for poly in polys_of(geoms_ll[ine])]

    xs = [x for rings in geoms_utm for x, _ in rings[0]]
    ys = [y for rings in geoms_utm for _, y in rings[0]]
    x0, x1 = int(min(xs) // CELL * CELL), int(max(xs) // CELL * CELL)
    y0, y1 = int(min(ys) // CELL * CELL), int(max(ys) // CELL * CELL)
    cells = [(cx, cy) for cx in range(x0, x1 + 1, CELL) for cy in range(y0, y1 + 1, CELL)
             if cell_touches(cx, cy, geoms_utm)]
    print(f"Municipios: {', '.join(overview[i]['properties']['name'] for i in targets)}")
    print(f"{len(cells)} cuadrados de {CELL} m a descargar", flush=True)

    by_ine = {ine: {} for ine in targets}  # ine -> ref -> feature
    failed = []
    t0 = time.time()
    fresh = 0
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(fetch_cell, cx, cy): (cx, cy) for cx, cy in cells}
        for k, fut in enumerate(as_completed(futs), 1):
            cx, cy = futs[fut]
            try:
                txt, cached = fut.result()
            except Exception as e:
                failed.append((cx, cy, repr(e)))
                print(f"[{k}/{len(cells)}] ERROR {cx},{cy}: {e}", flush=True)
                continue
            fresh += 0 if cached else 1
            n = 0
            for f in be.parse_buildings(txt):
                pt = f["geometry"]["coordinates"][0][0][0]
                for ine in targets:
                    if be.point_in_geom(pt, geoms_ll[ine]):
                        by_ine[ine][f["properties"]["ref"]] = f
                        n += 1
                        break
            el = time.time() - t0
            eta = el / fresh * (len(cells) - k) if fresh else 0
            print(f"[{k}/{len(cells)}] {cx},{cy}: {n} edificios"
                  f"{' (caché)' if cached else ''} · {el/60:.0f} min, quedan ~{eta/60:.0f} min", flush=True)

    index_path = os.path.join(OUT_DIR, "index.json")
    with open(index_path, encoding="utf-8") as fh:
        index = json.load(fh)
    for ine in targets:
        feats = list(by_ine[ine].values())
        fname = f"{ine}.geojson"
        with open(os.path.join(OUT_DIR, fname), "w", encoding="utf-8") as fh:
            json.dump({"type": "FeatureCollection", "features": feats}, fh,
                      ensure_ascii=False, separators=(",", ":"))
        index[ine] = {"name": overview[ine]["properties"]["name"], "file": f"./edificios/{fname}",
                      "n": len(feats), "catastro": "wfs"}
        print(f"{ine} {overview[ine]['properties']['name']}: {len(feats)} edificios")
    with open(index_path, "w", encoding="utf-8") as fh:
        json.dump(dict(sorted(index.items())), fh, ensure_ascii=False, indent=1)

    if LOST:
        print(f"\n{len(LOST)} trozos sin datos (el servidor falla siempre con ellos):")
        for l in LOST:
            print("  ", l)
    if failed:
        print(f"\n{len(failed)} cuadrados fallidos (relanza el script para reintentarlos):")
        for f in failed:
            print("  ", f)
    else:
        print("\nHecho, sin cuadrados fallidos.")


if __name__ == "__main__":
    main()
