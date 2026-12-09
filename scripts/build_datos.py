"""
Tablas de estadísticas para descargar (apartado «Datos» de la web):

    datos/municipios.csv   y .json
    datos/provincias.csv   y .json
    datos/comunidades.csv  y .json

Salen de edificios/index.json (edificios, décadas, año medio) y de
edificios/usos.json (viviendas y edificios por uso). Los CSV van en UTF-8
(con BOM, para que Excel lea bien las tildes), separados por comas y con
punto decimal. Los nombres de columna están en inglés, como es habitual en
datos abiertos; están explicados en la web y en el README.

Uso (al final, después de build_usos.py):
    python scripts/build_datos.py

Si se actualizan los datos, cambiar también SOURCES (fechas).
"""
import csv
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)
OUT = os.path.join(SITE, "datos")

# Provincia (2 primeras cifras del INE) -> (nombre, comunidad). Igual que js/stats.js.
PROV = {
    "01": ("Araba/Álava", "País Vasco"), "02": ("Albacete", "Castilla-La Mancha"),
    "03": ("Alicante/Alacant", "Comunitat Valenciana"), "04": ("Almería", "Andalucía"),
    "05": ("Ávila", "Castilla y León"), "06": ("Badajoz", "Extremadura"),
    "07": ("Illes Balears", "Illes Balears"), "08": ("Barcelona", "Cataluña"),
    "09": ("Burgos", "Castilla y León"), "10": ("Cáceres", "Extremadura"),
    "11": ("Cádiz", "Andalucía"), "12": ("Castellón/Castelló", "Comunitat Valenciana"),
    "13": ("Ciudad Real", "Castilla-La Mancha"), "14": ("Córdoba", "Andalucía"),
    "15": ("A Coruña", "Galicia"), "16": ("Cuenca", "Castilla-La Mancha"),
    "17": ("Girona", "Cataluña"), "18": ("Granada", "Andalucía"),
    "19": ("Guadalajara", "Castilla-La Mancha"), "20": ("Gipuzkoa", "País Vasco"),
    "21": ("Huelva", "Andalucía"), "22": ("Huesca", "Aragón"),
    "23": ("Jaén", "Andalucía"), "24": ("León", "Castilla y León"),
    "25": ("Lleida", "Cataluña"), "26": ("La Rioja", "La Rioja"),
    "27": ("Lugo", "Galicia"), "28": ("Madrid", "Comunidad de Madrid"),
    "29": ("Málaga", "Andalucía"), "30": ("Murcia", "Región de Murcia"),
    "31": ("Navarra", "Navarra"), "32": ("Ourense", "Galicia"),
    "33": ("Asturias", "Asturias"), "34": ("Palencia", "Castilla y León"),
    "35": ("Las Palmas", "Canarias"), "36": ("Pontevedra", "Galicia"),
    "37": ("Salamanca", "Castilla y León"), "38": ("Santa Cruz de Tenerife", "Canarias"),
    "39": ("Cantabria", "Cantabria"), "40": ("Segovia", "Castilla y León"),
    "41": ("Sevilla", "Andalucía"), "42": ("Soria", "Castilla y León"),
    "43": ("Tarragona", "Cataluña"), "44": ("Teruel", "Aragón"),
    "45": ("Toledo", "Castilla-La Mancha"), "46": ("Valencia/València", "Comunitat Valenciana"),
    "47": ("Valladolid", "Castilla y León"), "48": ("Bizkaia", "País Vasco"),
    "49": ("Zamora", "Castilla y León"), "50": ("Zaragoza", "Aragón"),
    "51": ("Ceuta", "Ceuta"), "52": ("Melilla", "Melilla"),
    # Territorio mancomunado (Campoo-Cabuérniga): no es un municipio; en las
    # tablas de provincias y comunidades se suma a Cantabria.
    "53": ("Cantabria (mancomunado)", "Cantabria"),
}
PROV_OF = {"53": "39"}

# Origen de los datos de edificios y fecha de la última actualización
# (las mismas fechas que la carátula de index.html).
SOURCES = {
    "01": ("Diputación Foral de Álava", "2026-11-01"),
    "20": ("Gipuzkoako Foru Aldundia", "2026-12-05"),
    "31": ("Gobierno de Navarra", "2026-09-30"),
    "48": ("Bizkaiko Foru Aldundia", "2026-12-01"),
}
DG = ("Dirección General del Catastro", "2026-08-21")

BANDS = [("A1950", "pre_1950"), ("A1950_1959", "y1950_1959"), ("A1960_1969", "y1960_1969"),
         ("A1970_1979", "y1970_1979"), ("A1980_1989", "y1980_1989"), ("A1990_1999", "y1990_1999"),
         ("A2000_2009", "y2000_2009"), ("A2010", "y2010_plus")]
USES = [("1_residential", "residential"), ("2_agriculture", "agriculture"),
        ("3_industrial", "industrial"), ("4_1_office", "office"), ("4_2_retail", "retail"),
        ("4_3_publicServices", "public_services"), ("5_ancillary", "ancillary"),
        ("desconocido", "unknown")]


def empty_acc():
    return {"n": 0, "known": 0, "year_w": 0.0, "dw": 0, "munis": 0,
            "bands": {k: 0 for k, _ in BANDS},
            "uses": {k: [0, 0, 0] for k, _ in USES}}  # [edificios, suma de años, con año]


def add(acc, d, u):
    acc["munis"] += 1
    acc["n"] += d.get("n", 0)
    if d.get("total") and d.get("avg_year"):
        acc["known"] += d["total"]
        acc["year_w"] += d["avg_year"] * d["total"]  # como js/stats.js
    for k, _ in BANDS:
        acc["bands"][k] += (d.get("counts") or {}).get(k, 0)
    if u:
        acc["dw"] += u.get("dw", 0)
        for k, _ in USES:
            v = u["u"].get(k)
            if v:
                for i in range(3):
                    acc["uses"][k][i] += v[i]


def stat_cols(acc):
    row = {
        "buildings": acc["n"],
        "buildings_known_year": acc["known"],
        "avg_year": round(acc["year_w"] / acc["known"], 1) if acc["known"] else None,
    }
    for k, col in BANDS:
        row[col] = acc["bands"][k]
    row["dwellings"] = acc["dw"]
    for k, col in USES:
        n, ysum, known = acc["uses"][k]
        row[col] = n
        row[col + "_avg_year"] = round(ysum / known, 1) if known else None
    return row


def write(name, rows):
    with open(os.path.join(OUT, name + ".csv"), "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    with open(os.path.join(OUT, name + ".json"), "w", encoding="utf-8") as fh:
        json.dump(rows, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"datos/{name}: {len(rows)} filas")


def main():
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(SITE, "edificios", "index.json"), encoding="utf-8") as fh:
        index = json.load(fh)
    usos_path = os.path.join(SITE, "edificios", "usos.json")
    usos = {}
    if os.path.exists(usos_path):
        with open(usos_path, encoding="utf-8") as fh:
            usos = json.load(fh)

    munis, provs, ccaas = [], {}, {}
    for ine in sorted(index):
        d = index[ine]
        pc = ine[:2]
        prov, ccaa = PROV.get(pc, ("", ""))
        src, date = SOURCES.get(pc, DG)
        acc = empty_acc()
        add(acc, d, usos.get(ine))
        munis.append({"ine": ine, "name": d["name"], "province_code": pc, "province": prov,
                      "region": ccaa, "source": src, "source_date": date, **stat_cols(acc)})
        add(provs.setdefault(PROV_OF.get(pc, pc), empty_acc()), d, usos.get(ine))
        add(ccaas.setdefault(ccaa, empty_acc()), d, usos.get(ine))

    write("municipios", munis)
    write("provincias", [
        {"province_code": pc, "province": PROV[pc][0], "region": PROV[pc][1],
         "source": SOURCES.get(pc, DG)[0], "source_date": SOURCES.get(pc, DG)[1],
         "municipalities": acc["munis"], **stat_cols(acc)}
        for pc, acc in sorted(provs.items())])
    write("comunidades", [
        {"region": c, "provinces": sum(1 for p in provs if PROV[p][1] == c),
         "municipalities": acc["munis"], **stat_cols(acc)}
        for c, acc in sorted(ccaas.items(), key=lambda x: x[0])])


if __name__ == "__main__":
    main()
