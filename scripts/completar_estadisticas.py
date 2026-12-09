"""
Completa las estadísticas por municipio a partir de los propios edificios
(formato compacto edificios/<INE>.json.gz, ver compactar_edificios.py):

1. index.json: municipios sin "counts"/"total"/"avg_year" (los de la
   primera descarga de Galicia) -> se calculan.
2. espana_overview.geojson: copia los datos del índice a cada municipio, y
   para los TERRITORIOS MANCOMUNADOS (INE 53xxx: tierras compartidas por
   varios municipios, sin catastro propio) calcula la estadística con los
   edificios que caen dentro de su polígono (están en los ficheros de los
   municipios vecinos) y los marca con "shared": true. Esos edificios ya
   cuentan en sus municipios: no se suman a las estadísticas de la web.

Uso:  python scripts/completar_estadisticas.py
Hay que relanzarlo tras build_edificios*.py + compactar_edificios.py.
"""
import json
import os
import sys
import time

from compactar_edificios import read_compact, SCALE

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EDIF = os.path.join(ROOT, "edificios")
INDEX = os.path.join(EDIF, "index.json")
OVERVIEW = os.path.join(ROOT, "espana_overview.geojson")

# Mismas bandas y reglas que build_edificios.py (Stats)
BANDS = [("A1950", 1950), ("A1950_1959", 1960), ("A1960_1969", 1970), ("A1970_1979", 1980),
         ("A1980_1989", 1990), ("A1990_1999", 2000), ("A2000_2009", 2010), ("A2010", 10 ** 9)]


class Stats:
    def __init__(self):
        self.counts = {k: 0 for k, _ in BANDS}
        self.n = self.total = self.year_sum = 0

    def add(self, year):
        self.n += 1
        if not year:
            return
        self.total += 1
        self.year_sum += year
        for k, lim in BANDS:
            if year < lim:
                self.counts[k] += 1
                break

    def as_dict(self):
        return {"n": self.n, "counts": self.counts, "total": self.total,
                "avg_year": round(self.year_sum / self.total, 1) if self.total else None}


def buildings(ine):
    """(año, x, y) de cada edificio: punto = primer vértice de su primer anillo."""
    c = read_compact(os.path.join(EDIF, f"{ine}.json.gz"))
    px = py = 0
    for _ref, year, _cond, _use, _dw, polys in c["f"]:
        first = None
        for rings in polys:
            for flat in rings:
                for i in range(0, len(flat), 2):
                    px += flat[i]
                    py += flat[i + 1]
                    if first is None:
                        first = (px / SCALE, py / SCALE)
        yield year, first[0], first[1]


def polys_of(geom):
    return [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]


def bbox(geom):
    xs = [x for p in polys_of(geom) for x, _ in p[0]]
    ys = [y for p in polys_of(geom) for _, y in p[0]]
    return min(xs), min(ys), max(xs), max(ys)


def in_ring(x, y, ring):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def in_geom(x, y, geom):
    for poly in polys_of(geom):
        if in_ring(x, y, poly[0]) and not any(in_ring(x, y, h) for h in poly[1:]):
            return True
    return False


def save_json(path, data, **kw):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, **kw)
    for _ in range(20):  # OneDrive a veces bloquea el fichero un momento
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            time.sleep(0.5)
    raise SystemExit(f"No se pudo escribir {path}")


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    with open(INDEX, encoding="utf-8") as f:
        index = json.load(f)

    # 1) Municipios del índice sin estadística
    missing = [ine for ine, d in index.items() if "counts" not in d or "total" not in d]
    print(f"1) Municipios sin estadística en index.json: {len(missing)}")
    for k, ine in enumerate(missing, 1):
        st = Stats()
        for year, _x, _y in buildings(ine):
            st.add(year)
        index[ine].update(st.as_dict())
        if k % 50 == 0 or k == len(missing):
            print(f"   {k}/{len(missing)}", flush=True)
    if missing:
        save_json(INDEX, index, indent=1)

    # 2) Mapa general
    with open(OVERVIEW, encoding="utf-8") as f:
        ov = json.load(f)
    muni_bbox = {}
    for ft in ov["features"]:
        ine = ft["properties"]["ine"]
        if ine in index:
            muni_bbox[ine] = bbox(ft["geometry"])

    # Zonas sin catastro propio: mancomunados (53xxx) y cualquier otra que no
    # esté en el índice (p. ej. Novetlè, dentro de Xàtiva), salvo Gibraltar
    # (54xxx en los límites del IGN), que no es España.
    for ft in ov["features"]:
        if ft["properties"]["ine"].startswith("54"):
            ft["properties"]["foreign"] = True
    shared = [ft for ft in ov["features"]
              if ft["properties"]["ine"] not in index and not ft["properties"]["ine"].startswith("54")]
    print(f"2) Zonas sin catastro propio (mancomunados y similares): {len(shared)}")
    for k, ft in enumerate(shared, 1):
        g = ft["geometry"]
        x0, y0, x1, y1 = bbox(g)
        st = Stats()
        st.n = 0
        for ine, (a0, b0, a1, b1) in muni_bbox.items():
            if a1 < x0 or a0 > x1 or b1 < y0 or b0 > y1:
                continue
            for year, x, y in buildings(ine):
                if x0 <= x <= x1 and y0 <= y <= y1 and in_geom(x, y, g):
                    st.add(year)
        ft["properties"].update(st.as_dict())
        ft["properties"]["shared"] = True
        print(f"   {k}/{len(shared)} {ft['properties']['name'][:50]}: {st.n} edificios", flush=True)

    changed = 0
    for ft in ov["features"]:
        p = ft["properties"]
        d = index.get(p["ine"])
        if d:
            new = {"n": d.get("n", 0), "counts": d.get("counts"), "total": d.get("total", 0), "avg_year": d.get("avg_year")}
            if any(p.get(k) != v for k, v in new.items()):
                p.update(new)
                changed += 1
    print(f"   municipios actualizados desde el índice: {changed}")
    save_json(OVERVIEW, ov, separators=(",", ":"))
    still = [ft["properties"]["name"] for ft in ov["features"]
             if not ft["properties"].get("total") and not ft["properties"].get("foreign")]
    print(f"Hecho. Zonas que siguen sin ningún edificio con año: {len(still)} {still[:10]}")


if __name__ == "__main__":
    main()
