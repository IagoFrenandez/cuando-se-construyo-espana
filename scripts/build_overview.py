"""
Genera espana_overview.geojson: un polígono por municipio de España
(límites del IGN vía es-atlas) con la estadística de antigüedad de sus
edificios, sacada de edificios/index.json.

Uso (después de build_edificios*.py y compactar_edificios.py):
    python scripts/build_overview.py
    python scripts/completar_estadisticas.py   # siempre después de este

Los municipios sin estadística en el índice salen sin datos;
completar_estadisticas.py los calcula y añade los territorios compartidos.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from build_edificios import OUT_DIR, SITE  # noqa: E402
from municipios import load_municipios  # noqa: E402


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    index_path = os.path.join(OUT_DIR, "index.json")
    with open(index_path, encoding="utf-8") as fh:
        index = json.load(fh)

    feats = []
    with_data = 0
    for m in load_municipios():
        s = index.get(m["ine"], {})
        if s.get("total"):
            with_data += 1
        feats.append({
            "type": "Feature",
            "properties": {"ine": m["ine"], "name": m["name"], "counts": s.get("counts"),
                           "total": s.get("total", 0), "n": s.get("n", 0),
                           "avg_year": s.get("avg_year")},
            "geometry": m["geometry"],
        })
    out = os.path.join(SITE, "espana_overview.geojson")
    with open(out, "w", encoding="utf-8") as fh:
        json.dump({"type": "FeatureCollection", "features": feats}, fh,
                  ensure_ascii=False, separators=(",", ":"))
    print(f"{out}: {len(feats)} municipios, {with_data} con datos de edificios")


if __name__ == "__main__":
    main()
