"""Resumen por uso del edificio, para el apartado Estadísticas de la web.

Recorre todos los edificios/<INE>.json.gz (formato compacto, ver
compactar_edificios.py) o, si no existe, edificios/<INE>.geojson, y
escribe edificios/usos.json con, por municipio:

  { "<INE>": { "dw": <viviendas>,
               "u": { "<uso>": [n, suma_años, n_con_año, b0, ..., b7] } } }

donde b0..b7 son los edificios de ese uso por década, con las mismas
bandas que index.json (antes de 1950, 1950-59, ..., 2010 en adelante).
Sólo se usan las propiedades de cada edificio, no la geometría.

Uso:  python scripts/build_usos.py [--workers N]
Tarda unos minutos. Se puede volver a lanzar cuando cambien los datos.
"""
import argparse
import json
import os
import re
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed

from compactar_edificios import read_compact

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EDIF = os.path.join(ROOT, "edificios")
OUT = os.path.join(EDIF, "usos.json")

PROPS_RE = re.compile(rb'"properties":(\{[^{}]*\})')


def band(year):
    if year < 1950:
        return 0
    if year >= 2010:
        return 7
    return (year - 1950) // 10 + 1


def iter_props(path):
    if path.endswith(".json.gz"):
        c = read_compact(path)
        for _ref, year, cond, use, dw, _geom in c["f"]:
            yield {"year": year or None, "use": c["use"][use], "dw": dw}
    else:
        with open(path, "rb") as f:
            data = f.read()
        for m in PROPS_RE.finditer(data):
            yield json.loads(m.group(1))


def process(path):
    ine = os.path.basename(path)[:5]
    uses = {}
    dw = 0
    for p in iter_props(path):
        use = p.get("use") or "desconocido"
        row = uses.get(use)
        if row is None:
            row = uses[use] = [0, 0, 0] + [0] * 8
        row[0] += 1
        y = p.get("year")
        if isinstance(y, int) and y > 0:
            row[1] += y
            row[2] += 1
            row[3 + band(y)] += 1
        d = p.get("dw")
        if isinstance(d, int) and d > 0:
            dw += d
    return ine, {"dw": dw, "u": uses}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    args = ap.parse_args()

    # Por municipio, el formato compacto si existe; si no, el GeoJSON.
    by_ine = {}
    for n in os.listdir(EDIF):
        if n[:5].isdigit() and n.endswith(".geojson"):
            by_ine.setdefault(n[:5], os.path.join(EDIF, n))
    for n in os.listdir(EDIF):
        if n[:5].isdigit() and n.endswith(".json.gz"):
            by_ine[n[:5]] = os.path.join(EDIF, n)
    files = sorted(by_ine.values())
    print(f"{len(files)} municipios, {args.workers} procesos", flush=True)
    out = {}
    t0 = time.time()
    with ProcessPoolExecutor(args.workers) as ex:
        futs = [ex.submit(process, f) for f in files]
        for i, fut in enumerate(as_completed(futs), 1):
            ine, res = fut.result()
            out[ine] = res
            if i % 500 == 0 or i == len(files):
                print(f"  {i}/{len(files)}  ({time.time() - t0:.0f} s)", flush=True)

    out = dict(sorted(out.items()))
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    for _ in range(20):  # OneDrive a veces bloquea el fichero un momento
        try:
            os.replace(tmp, OUT)
            break
        except PermissionError:
            time.sleep(0.5)
    total = sum(r[0] for v in out.values() for r in v["u"].values())
    print(f"Hecho: {total:,} edificios -> {OUT} ({os.path.getsize(OUT) / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
