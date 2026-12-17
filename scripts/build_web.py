"""
Ficheros compactos que carga la web (carpeta web/), sin perder nada:

  web/municipios.json  polígono + estadística de cada municipio (reúne
                       espana_overview.geojson e edificios/index.json,
                       que llevaban la estadística repetida). ~2,5 veces
                       menos que los dos juntos.
  web/usos.json        edificios por uso (de edificios/usos.json); la web
                       lo pide sólo al acercarse al apartado Estadística.

Formato de web/municipios.json:
  {"v": 1, "scale": 100000, "bands": [8 claves de década],
   "m": [[ine, nombre, flags, n, año_medio×10, [8 recuentos] | 0, polígonos], ...]}
  - flags: 1 = territorio compartido (sin catastro propio), 2 = fuera de
    España, 4 = tiene fichero de edificios (edificios/<ine>.json.gz).
  - n: edificios; los recuentos son los de año conocido (su suma = total).
  - polígonos: [[anillo, ...], ...]; cada anillo, lista plana de enteros
    (grados × scale) en diferencias, que siguen a lo largo de todo el
    fichero; el anillo no repite el primer punto. Misma idea que
    edificios/<ine>.json.gz (scripts/compactar_edificios.py).

Formato de web/usos.json:
  {"v": 1, "uses": [8 claves de uso], "m": {ine: [viviendas, u0, ..., u7]}}
  - u = 0 si no hay edificios de ese uso; si no, [n, año_medio×10, 8 recuentos por década].

Uso (al final, después de completar_estadisticas.py y build_usos.py):
    python scripts/build_web.py
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)
OUT = os.path.join(SITE, "web")
SCALE = 100_000  # los límites del IGN vienen con 5 decimales: sin pérdida

BANDS = ["A1950", "A1950_1959", "A1960_1969", "A1970_1979", "A1980_1989",
         "A1990_1999", "A2000_2009", "A2010"]
USES = ["1_residential", "2_agriculture", "3_industrial", "4_1_office", "4_2_retail",
        "4_3_publicServices", "5_ancillary", "desconocido"]


def avg10(avg):
    return round(avg * 10) if avg else 0


def main():
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(SITE, "espana_overview.geojson"), encoding="utf-8") as fh:
        overview = json.load(fh)["features"]
    with open(os.path.join(SITE, "edificios", "index.json"), encoding="utf-8") as fh:
        index = json.load(fh)

    px = py = 0
    rows, seen = [], set()
    for f in overview:
        p = f["properties"]
        ine = p["ine"]
        seen.add(ine)
        # estadística: la del índice si el municipio tiene catastro propio;
        # si no (territorios compartidos), la calculada en el propio overview
        s = index.get(ine, p)
        counts = s.get("counts")
        flags = (1 if p.get("shared") else 0) | (2 if p.get("foreign") else 0) | (4 if ine in index else 0)
        g = f["geometry"]
        polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
        enc = []
        for poly in polys:
            rings = []
            for ring in poly:
                pts = ring[:-1] if len(ring) > 1 and ring[0] == ring[-1] else ring
                flat, last = [], None
                for x, y in pts:
                    ix, iy = round(x * SCALE), round(y * SCALE)
                    if (ix, iy) == last:
                        continue
                    flat += [ix - px, iy - py]
                    px, py, last = ix, iy, (ix, iy)
                rings.append(flat)
            enc.append(rings)
        rows.append([ine, p["name"], flags, s.get("n", 0) or 0, avg10(s.get("avg_year")),
                     [counts.get(b, 0) for b in BANDS] if counts else 0, enc])
    # municipios con edificios pero sin polígono (no debería haber)
    for ine in sorted(set(index) - seen):
        s = index[ine]
        c = s.get("counts")
        rows.append([ine, s["name"], 4, s.get("n", 0), avg10(s.get("avg_year")),
                     [c.get(b, 0) for b in BANDS] if c else 0, []])
        print("aviso: sin polígono", ine, s["name"])
    path = os.path.join(OUT, "municipios.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"v": 1, "scale": SCALE, "bands": BANDS, "m": rows}, fh,
                  ensure_ascii=False, separators=(",", ":"))
    print(f"web/municipios.json: {len(rows)} municipios, {os.path.getsize(path) / 1024:.0f} KB")

    usos_path = os.path.join(SITE, "edificios", "usos.json")
    if os.path.exists(usos_path):
        with open(usos_path, encoding="utf-8") as fh:
            usos = json.load(fh)
        out = {}
        for ine, v in usos.items():
            unknown = set(v["u"]) - set(USES)
            assert not unknown, (ine, unknown)
            row = [v.get("dw", 0)]
            for k in USES:
                a = v["u"].get(k)  # [n, suma de años, con año, 8 décadas]
                row.append([a[0], round(a[1] / a[2] * 10) if a[2] else 0] + a[3:] if a else 0)
            out[ine] = row
        path = os.path.join(OUT, "usos.json")
        with open(path, "w", encoding="utf-8") as fh:
            json.dump({"v": 1, "uses": USES, "m": out}, fh, separators=(",", ":"))
        print(f"web/usos.json: {len(out)} municipios, {os.path.getsize(path) / 1024:.0f} KB")


if __name__ == "__main__":
    main()
