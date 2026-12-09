"""
Edificios de los territorios con catastro FORAL, que no están en el
servicio de la DG del Catastro: Bizkaia, Gipuzkoa, Álava y Navarra.
Cada uno publica sus edificios en INSPIRE (ATOM), pero con su propia
forma de guardar fechas, usos y coordenadas; aquí hay un adaptador por
territorio que lo deja todo en el mismo formato que build_edificios.py.

Uso:
    python scripts/build_edificios_foral.py                  # los cuatro
    python scripts/build_edificios_foral.py --only bizkaia,alava
Después: python scripts/build_overview.py

Particularidades (revisadas a mano con muestras, dic. 2026):
  - Año: Navarra lo da en <beginning>, Bizkaia y Gipuzkoa en <end>, Álava
    en <anyPoint>. En Navarra más de la mitad de edificios tienen
    exactamente 1900, y en Bizkaia y Gipuzkoa también abunda: es un valor
    de relleno, así que en esos tres se guarda como sin dato.
  - Gipuzkoa: sólo ~53 % de edificios con año; usa "commerceAndServices"
    para comercio, oficinas y servicios (va a "Comercial") y da todos los
    edificios como "functional" (se guarda el estado como sin dato).
  - Álava: datos de mayo de 2023. Su servidor corta las conexiones que no
    se identifican como un navegador, de ahí el User-Agent completo.
  - "ancillary" (anexos: garajes, trasteros, casetas) es un uso propio.
  - Coordenadas: EPSG:4258 (lat, lon) en Bizkaia, Álava y Navarra;
    EPSG:3042 (ETRS89 UTM 30, norte primero) en Gipuzkoa.
  - Los ficheros de Navarra van por zonas y el de Gipuzkoa es uno solo,
    así que cada edificio se asigna a su municipio por su posición.

Licencias: citar a Diputación Foral de Bizkaia, Gipuzkoako Foru Aldundia,
Diputación Foral de Álava y Gobierno de Navarra (CC BY 4.0).
"""
import argparse
import io
import json
import os
import re
import sys
import threading
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from build_edificios import OUT_DIR, Stats, point_in_geom, utm_to_lonlat  # noqa: E402
from municipios import load_municipios  # noqa: E402

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"}

TERRITORIES = {
    "bizkaia": {"prefix": "48", "tag": "foral-BI"},
    "gipuzkoa": {"prefix": "20", "tag": "foral-GI"},
    "alava": {"prefix": "01", "tag": "foral-AL"},
    "navarra": {"prefix": "31", "tag": "foral-NA"},
}

BIZKAIA_FEED = "https://apli.bizkaia.eus/apps/Danok/INSPIRE/buildings.xml"
GIPUZKOA_ZIP = "https://b5m.gipuzkoa.eus/inspire/download/GML/ES.GFA.BU.zip"
ALAVA_ZIP = "https://geo.araba.eus/deskargak/INSPIRE/BU/GML/4258/BU_4258_GML.zip"
NAVARRA_FEED = ("https://filescartografia.navarra.es/2_CARTOGRAFIA_TEMATICA/2_7_CATASTRO/"
                "2_7_3_INSPIRE_ATOM/2_7_3_2_BU/Buildings_ServiceATOM_Navarra.xml")


def fetch(url, timeout=600):
    last = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
                return r.read()
        except Exception as e:
            last = e
            time.sleep(5 * (attempt + 1))
    raise last


# ---------------------------------------------------------------------
# Lectura genérica de edificios INSPIRE (cualquier prefijo de espacio
# de nombres: bu-core2d, bu-ext2d…), por trozos para ficheros de 1 GB.
# ---------------------------------------------------------------------
RE_END = re.compile(r"</([\w-]+):Building>")


def iter_blocks(chunks):
    buf = ""
    for chunk in chunks:
        buf += chunk
        while True:
            m = RE_END.search(buf)
            if not m:
                break
            start_tag = f"<{m.group(1)}:Building"
            s = buf.rfind(start_tag, 0, m.start())
            while s >= 0 and buf[s + len(start_tag)] not in " >\t\r\n":
                s = buf.rfind(start_tag, 0, s)  # saltar <x:BuildingPart…
            if s >= 0:
                yield buf[s:m.end()]
            buf = buf[m.end():]


def text_chunks(fh, size=1 << 22):
    while True:
        c = fh.read(size)
        if not c:
            return
        yield c.decode("utf-8", "replace")


RE_POLY = re.compile(r"<gml:(PolygonPatch|Polygon)\b.*?</gml:\1>", re.S)
RE_EXT = re.compile(r"<gml:exterior>.*?<gml:posList[^>]*>(.*?)</gml:posList>", re.S)
RE_INT = re.compile(r"<gml:interior>.*?<gml:posList[^>]*>(.*?)</gml:posList>", re.S)
RE_DATE = re.compile(r"<[\w-]+:dateOfConstruction\b[^>]*>(.*?)</[\w-]+:dateOfConstruction>", re.S)
RE_USE = re.compile(r"<[\w-]+:currentUse\b[^>]*?(?:/>|>.*?</[\w-]+:currentUse>)", re.S)
RE_COND = re.compile(r"<[\w-]+:conditionOfConstruction\b[^>]*>")
RE_DW = re.compile(r"<[\w-]+:numberOfDwellings\b[^>]*>(\d+)<")
RE_REF = re.compile(r"<[\w-]+:reference>([^<]+)<")
RE_LOCALID = re.compile(r"<[\w-]+:localId>([^<]+)<")

USE_MAP = {
    "residential": "1_residential", "individualresidence": "1_residential",
    "collectiveresidence": "1_residential", "1residential": "1_residential",
    "agriculture": "2_agriculture",
    "industrial": "3_industrial",
    "office": "4_1_office",
    "retail": "4_2_retail", "trade": "4_2_retail", "commerceandservices": "4_2_retail",
    "publicservices": "4_3_publicServices",
    "ancillary": "5_ancillary",
}
COND_OK = {"functional", "declined", "ruin", "demolished"}


def codelist_value(tag):
    """Valor de un elemento de lista de códigos: xlink:href (último tramo),
    xlink:title o texto."""
    m = re.search(r'xlink:href="[^"]*/(\w+)"', tag)
    if m:
        return m.group(1)
    m = re.search(r'xlink:title="([^"]+)"', tag)
    if m:
        return m.group(1)
    m = re.search(r">\s*([^<]+?)\s*<", tag)
    return m.group(1) if m else ""


def make_parser(territory):
    def to_lonlat(a, b):
        if territory == "gipuzkoa":  # EPSG:3042: norte, este (UTM 30)
            return utm_to_lonlat(b, a, 30)
        return [round(b, 6), round(a, 6)]  # EPSG:4258: lat, lon

    def ring(poslist):
        v = poslist.split()
        return [to_lonlat(float(v[i]), float(v[i + 1])) for i in range(0, len(v) - 1, 2)]

    def parse(b):
        polys = []
        for pm in RE_POLY.finditer(b):
            p = pm.group(0)
            ext = RE_EXT.search(p)
            if ext:
                polys.append([ring(ext.group(1))] + [ring(r) for r in RE_INT.findall(p)])
        if not polys:
            return None
        year = None
        d = RE_DATE.search(b)
        if d:
            for f in ("beginning", "end", "anyPoint"):
                v = re.search(rf"<[\w-]+:{f}\b[^>]*>(\d{{4}})", d.group(1))
                if v:
                    year = int(v.group(1))
                    break
        if year is not None and (year < 1000 or year > 2030):
            year = None
        if territory in ("navarra", "bizkaia", "gipuzkoa") and year == 1900:
            year = None  # valor de relleno, no un año real
        u = RE_USE.search(b)
        use_raw = re.sub(r"[^a-z0-9]", "", codelist_value(u.group(0)).lower()) if u else ""
        c = RE_COND.search(b)
        cond = codelist_value(c.group(0)).strip() if c else ""
        if territory == "gipuzkoa" or cond not in COND_OK:
            cond = "-"
        dw = RE_DW.search(b)
        ref = RE_REF.search(b) or RE_LOCALID.search(b)
        props = {"ref": ref.group(1).strip() if ref else None, "year": year, "cond": cond,
                 "use": USE_MAP.get(use_raw, "desconocido"), "dw": int(dw.group(1)) if dw else 0}
        return {"type": "Feature", "properties": props,
                "geometry": {"type": "MultiPolygon", "coordinates": polys}}

    return parse


# ---------------------------------------------------------------------
# Asignación de cada edificio a su municipio (INE) por posición
# ---------------------------------------------------------------------
class MuniLocator:
    GRID = 0.001  # ~100 m: se memoriza el resultado por celda

    def __init__(self, munis):
        self.munis = munis
        self.cache = {}

    def locate(self, lon, lat):
        key = (round(lon / self.GRID), round(lat / self.GRID))
        if key in self.cache:
            return self.cache[key]
        ine = None
        near, near_d = None, 1e9
        for m in self.munis:
            x0, y0, x1, y1 = m["bbox"]
            if x0 <= lon <= x1 and y0 <= lat <= y1 and point_in_geom([lon, lat], m["geometry"]):
                ine = m["ine"]
                break
            # por si cae fuera de todos (límites simplificados en la costa
            # o en la frontera): el municipio de caja más cercana
            dx = max(x0 - lon, 0, lon - x1)
            dy = max(y0 - lat, 0, lat - y1)
            if dx * dx + dy * dy < near_d:
                near, near_d = m["ine"], dx * dx + dy * dy
        if ine is None and near_d < 0.03 ** 2:
            ine = near
        self.cache[key] = ine
        return ine


# ---------------------------------------------------------------------
class Writer:
    """Un GeoJSON por municipio, escrito a medida que llegan edificios."""

    def __init__(self, tag):
        self.tag = tag
        self.lock = threading.Lock()
        self.files = {}  # ine -> [fh, first, Stats]
        self.dropped = 0

    def emit(self, ine, feature):
        if ine is None:
            self.dropped += 1
            return
        s = json.dumps(feature, ensure_ascii=False, separators=(",", ":"))
        with self.lock:
            if ine not in self.files:
                fh = open(os.path.join(OUT_DIR, f"_foral_{ine}.geojson"), "w", encoding="utf-8")
                fh.write('{"type":"FeatureCollection","features":[')
                self.files[ine] = [fh, True, Stats()]
            entry = self.files[ine]
            entry[0].write(s if entry[1] else "," + s)
            entry[1] = False
            entry[2].add(feature["properties"]["year"])

    def finish(self, index, names):
        for ine, (fh, _, st) in self.files.items():
            fh.write("]}")
            fh.close()
            os.replace(os.path.join(OUT_DIR, f"_foral_{ine}.geojson"), os.path.join(OUT_DIR, f"{ine}.geojson"))
            index[ine] = {"name": names.get(ine, ine), "file": f"./edificios/{ine}.geojson",
                          "catastro": self.tag, **st.as_dict()}


def process_gml_stream(chunks, parse, locator, writer):
    n = 0
    for b in iter_blocks(chunks):
        f = parse(b)
        if not f:
            continue
        x, y = f["geometry"]["coordinates"][0][0][0]
        writer.emit(locator.locate(x, y), f)
        n += 1
    return n


def run_territory(name, munis_all, workers):
    cfg = TERRITORIES[name]
    munis = [m for m in munis_all if m["ine"].startswith(cfg["prefix"])]
    locator = MuniLocator(munis)
    writer = Writer(cfg["tag"])
    parse = make_parser(name)
    t0 = time.time()
    total = 0

    def from_zip_bytes(data, pick=lambda n: n.lower().endswith(".gml")):
        z = zipfile.ZipFile(io.BytesIO(data))
        cnt = 0
        for member in z.namelist():
            if pick(member):
                with z.open(member) as fh:
                    cnt += process_gml_stream(text_chunks(fh), parse, locator, writer)
        return cnt

    if name in ("bizkaia", "navarra"):
        feed = fetch(BIZKAIA_FEED if name == "bizkaia" else NAVARRA_FEED).decode("utf-8", "replace")
        pattern = r'href="([^"]+ES\.BFA\.BU\.\d+\.zip)"' if name == "bizkaia" else r'href="([^"]+BU_Navarra_\d+\.gml\.zip)"'
        urls = sorted(set(re.findall(pattern, feed)))
        print(f"{name}: {len(urls)} ficheros", flush=True)
        with ThreadPoolExecutor(max_workers=workers) as ex:
            futs = {ex.submit(lambda u: from_zip_bytes(fetch(u)), u): u for u in urls}
            for k, fut in enumerate(as_completed(futs), 1):
                try:
                    total += fut.result()
                except Exception as e:
                    print(f"  ERROR {futs[fut]}: {e}", flush=True)
                if k % 20 == 0 or k == len(urls):
                    print(f"  [{k}/{len(urls)}] {total} edificios · {time.time() - t0:.0f} s", flush=True)
    elif name == "gipuzkoa":
        print("gipuzkoa: descargando ZIP (35 MB, 1 GB de GML)…", flush=True)
        total = from_zip_bytes(fetch(GIPUZKOA_ZIP), pick=lambda n: n == "ES.GFA.BU.gml")
    elif name == "alava":
        print("alava: descargando ZIP…", flush=True)
        total = from_zip_bytes(fetch(ALAVA_ZIP))
    print(f"{name}: {total} edificios en {len(writer.files)} municipios "
          f"({writer.dropped} sin municipio) · {time.time() - t0:.0f} s", flush=True)
    return writer


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="bizkaia,gipuzkoa,alava,navarra")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    which = args.only.split(",") if args.only else list(TERRITORIES)

    os.makedirs(OUT_DIR, exist_ok=True)
    for fn in os.listdir(OUT_DIR):
        if fn.startswith("_foral_"):
            os.remove(os.path.join(OUT_DIR, fn))
    munis = load_municipios()
    names = {m["ine"]: m["name"] for m in munis}

    writers = [run_territory(t, munis, args.workers) for t in which]

    index_path = os.path.join(OUT_DIR, "index.json")
    with open(index_path, encoding="utf-8") as fh:
        index = json.load(fh)
    for w in writers:
        w.finish(index, names)
    tmp = index_path + ".part"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(dict(sorted(index.items())), fh, ensure_ascii=False, indent=1)
    for attempt in range(30):
        try:
            os.replace(tmp, index_path)
            break
        except PermissionError:
            time.sleep(1 + attempt)
    for t in which:
        pre = TERRITORIES[t]["prefix"]
        missing = [f"{m['ine']} {m['name']}" for m in munis if m["ine"].startswith(pre) and m["ine"] not in index]
        if missing:
            print(f"{t}: municipios sin edificios: {', '.join(missing)}")
    print("Hecho. Ahora: python scripts/build_overview.py")


if __name__ == "__main__":
    main()
