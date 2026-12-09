"""
Convierte edificios/<INE>.geojson al formato compacto edificios/<INE>.json.gz
(unas 11 veces más pequeño, SIN perder datos) y apunta index.json a él.

Formato (JSON comprimido con gzip):

  { "v": 1,
    "cond": ["-", "functional", ...],      # tablas de valores (el código es la posición)
    "use":  ["desconocido", "1_residential", ...],
    "f": [ [ref, year, cond, use, dw, [[anillo, ...], ...]], ... ] }

  - Un elemento de "f" por edificio; year/dw = 0 si no hay dato.
  - Geometría = MultiPolygon: lista de polígonos, cada uno lista de anillos.
  - Cada anillo es una lista plana [dx, dy, dx, dy, ...] de enteros en
    millonésimas de grado (6 decimales, la precisión de los datos), sin repetir
    el punto de cierre. Cada punto se guarda como diferencia con el punto
    anterior del fichero (el cursor sigue de un anillo y edificio al siguiente):
    así casi todos los números son pequeños y gzip los comprime muy bien.

Cada fichero se decodifica y se compara con el original antes de darlo por
bueno. Los .geojson NO se borran (están en .gitignore, no se suben).

Uso:  python scripts/compactar_edificios.py [--workers N] [--force]
Se puede relanzar: sólo convierte los municipios cuyo .geojson es más nuevo.
Hay que lanzarlo después de build_edificios*.py (que escriben .geojson).
"""
import argparse
import gzip
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EDIF = os.path.join(ROOT, "edificios")
INDEX = os.path.join(EDIF, "index.json")
SCALE = 1_000_000
PROPS = ("ref", "year", "cond", "use", "dw")


def compact_path(ine):
    return os.path.join(EDIF, f"{ine}.json.gz")


# ----------------------------------------------------------------------
# Codificar / decodificar
# ----------------------------------------------------------------------
def encode(gj):
    cond_t, use_t = ["-"], ["desconocido"]
    cond_i, use_i = {"-": 0}, {"desconocido": 0}

    def code(v, table, idx):
        if v is None:
            v = table[0]
        if v not in idx:
            idx[v] = len(table)
            table.append(v)
        return idx[v]

    px = py = 0
    feats = []
    for ft in gj["features"]:
        p = ft["properties"]
        extra = set(p) - set(PROPS)
        if extra:
            raise ValueError(f"propiedades no previstas: {extra}")
        g = ft["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        if g["type"] not in ("Polygon", "MultiPolygon"):
            raise ValueError(f"geometría no prevista: {g['type']}")
        out_polys = []
        for poly in polys:
            out_rings = []
            for ring in poly:
                pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
                flat = []
                for x, y in pts:
                    ix, iy = round(x * SCALE), round(y * SCALE)
                    flat += (ix - px, iy - py)
                    px, py = ix, iy
                out_rings.append(flat)
            out_polys.append(out_rings)
        feats.append([p.get("ref") or "", p.get("year") or 0, code(p.get("cond"), cond_t, cond_i),
                      code(p.get("use"), use_t, use_i), p.get("dw") or 0, out_polys])
    return {"v": 1, "cond": cond_t, "use": use_t, "f": feats}


def decode(c):
    """Inverso de encode(): devuelve un FeatureCollection (como hace app.js)."""
    px = py = 0
    feats = []
    for ref, year, cond, use, dw, polys in c["f"]:
        coords = []
        for rings in polys:
            out_rings = []
            for flat in rings:
                ring = []
                for i in range(0, len(flat), 2):
                    px += flat[i]
                    py += flat[i + 1]
                    ring.append([px / SCALE, py / SCALE])
                ring.append(ring[0])
                out_rings.append(ring)
            coords.append(out_rings)
        feats.append({"type": "Feature",
                      "properties": {"ref": ref, "year": year or None, "cond": c["cond"][cond],
                                     "use": c["use"][use], "dw": dw},
                      "geometry": {"type": "MultiPolygon", "coordinates": coords}})
    return {"type": "FeatureCollection", "features": feats}


def read_compact(path):
    with gzip.open(path, "rb") as f:
        return json.loads(f.read())


# ----------------------------------------------------------------------
# Verificación: el decodificado debe coincidir con el original
# ----------------------------------------------------------------------
def same(orig, dec):
    a, b = orig["features"], dec["features"]
    if len(a) != len(b):
        return f"nº de edificios {len(a)} != {len(b)}"
    for k, (fa, fb) in enumerate(zip(a, b)):
        pa, pb = fa["properties"], fb["properties"]
        for key in PROPS:
            va, vb = pa.get(key), pb.get(key)
            if key == "ref":
                va = va or ""
            if key == "year":
                va = va or None
            if key == "dw":
                va = va or 0
            if key == "cond" and va is None:
                va = "-"
            if key == "use" and va is None:
                va = "desconocido"
            if va != vb:
                return f"edificio {k}: {key} {va!r} != {vb!r}"
        ga = fa["geometry"]
        polys = [ga["coordinates"]] if ga["type"] == "Polygon" else ga["coordinates"]
        polys = [[ring if (len(ring) > 1 and ring[0] == ring[-1]) else ring + [ring[0]] for ring in poly]
                 for poly in polys]
        if polys != fb["geometry"]["coordinates"]:
            return f"edificio {k}: geometría distinta"
    return None


def convert(ine, src):
    with open(src, "rb") as f:
        gj = json.loads(f.read())
    c = encode(gj)
    data = json.dumps(c, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    err = same(gj, decode(json.loads(data)))
    if err:
        return ine, None, err
    dst = compact_path(ine)
    tmp = dst + ".tmp"
    with open(tmp, "wb") as f:
        f.write(gzip.compress(data, 9, mtime=0))
    for _ in range(20):  # OneDrive a veces bloquea el fichero un momento
        try:
            os.replace(tmp, dst)
            break
        except PermissionError:
            time.sleep(0.5)
    return ine, (os.path.getsize(src), os.path.getsize(dst)), None


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    ap.add_argument("--force", action="store_true", help="reconvertir aunque ya exista el .json.gz")
    args = ap.parse_args()

    with open(INDEX, encoding="utf-8") as f:
        index = json.load(f)

    todo = []
    for ine in index:
        src = os.path.join(EDIF, f"{ine}.geojson")
        dst = compact_path(ine)
        if not os.path.exists(src):
            continue
        if not args.force and os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(src):
            continue
        todo.append((ine, src))
    print(f"{len(todo)} municipios por convertir ({len(index)} en el índice), {args.workers} procesos", flush=True)

    t0 = time.time()
    before = after = 0
    errors = []
    with ProcessPoolExecutor(args.workers) as ex:
        futs = [ex.submit(convert, ine, src) for ine, src in todo]
        for i, fut in enumerate(as_completed(futs), 1):
            ine, sizes, err = fut.result()
            if err:
                errors.append((ine, err))
            else:
                before += sizes[0]
                after += sizes[1]
            if i % 250 == 0 or i == len(todo):
                print(f"  {i}/{len(todo)}  {before / 1e9:.2f} GB -> {after / 1e9:.2f} GB  ({time.time() - t0:.0f} s)", flush=True)

    # Apuntar el índice a los ficheros compactos que existan y estén al día
    changed = 0
    for ine, d in index.items():
        dst = compact_path(ine)
        if os.path.exists(dst) and ine not in dict(errors):
            rel = f"./edificios/{ine}.json.gz"
            if d.get("file") != rel:
                d["file"] = rel
                changed += 1
    if changed:
        tmp = INDEX + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(index, f, ensure_ascii=False, indent=1)
        for _ in range(20):
            try:
                os.replace(tmp, INDEX)
                break
            except PermissionError:
                time.sleep(0.5)
    print(f"index.json: {changed} municipios apuntan ahora al formato compacto")

    if errors:
        print(f"\n{len(errors)} municipios NO se convirtieron (siguen con su .geojson):")
        for ine, err in errors[:30]:
            print(f"  {ine}: {err}")
        sys.exit(1)
    total = sum(os.path.getsize(compact_path(i)) for i in index if os.path.exists(compact_path(i)))
    print(f"Hecho. Total formato compacto: {total / 1e9:.2f} GB")


if __name__ == "__main__":
    main()
