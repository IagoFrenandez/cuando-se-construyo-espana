"""
Genera el detalle edificio a edificio de los municipios de España a partir
del servicio ATOM INSPIRE de Edificios del Catastro (DG del Catastro:
todo el país menos País Vasco y Navarra, que tienen catastro foral).

Uso:
    python scripts/build_edificios.py                  # toda España
    python scripts/build_edificios.py --provinces 15,27
    python scripts/build_edificios.py --only 15900,15007
Opciones: --workers 4, --keep-zips (no borrar los ZIP), --force (rehacer
municipios ya hechos).

Es reanudable: los municipios que ya están en edificios/index.json se
saltan, así que si se corta basta con relanzarlo.

Salida (relativa a la carpeta de la web):
    edificios/<INE>.geojson   un fichero por municipio
    edificios/index.json      {ine: {name, file, n, catastro, counts, total, avg_year}}
Después: python scripts/build_overview.py  (capa de colores por municipio)

Sólo usa la librería estándar de Python (sin pyproj/shapely): la
proyección UTM -> lon/lat se hace a mano. El Catastro usa ETRS89 UTM
29/30/31 (EPSG:25829-25831) en la península y Baleares, y WGS84 UTM 28
(EPSG:32628) en Canarias; el huso se lee del propio GML.
"""
import argparse
import json
import math
import os
import re
import sys
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)
OUT_DIR = os.path.join(SITE, "edificios")
CACHE_DIR = os.path.join(HERE, ".cache_zips")
TOP_FEED = "https://www.catastro.hacienda.gob.es/INSPIRE/buildings/ES.SDGC.BU.atom.xml"
UA = "Mozilla/5.0 (compatible; edificios-espana-script)"

sys.path.insert(0, HERE)
from municipios import load_municipios  # noqa: E402

# ---------------------------------------------------------------------
# UTM inversa (Snyder), elipsoide GRS80 (WGS84 da lo mismo a esta escala)
# ---------------------------------------------------------------------
A = 6378137.0
F = 1 / 298.257222101
E2 = F * (2 - F)
EP2 = E2 / (1 - E2)
K0 = 0.9996
LON0 = math.radians(-9.0)  # huso 29 (lo usa build_edificios_wfs.py)
E1 = (1 - math.sqrt(1 - E2)) / (1 + math.sqrt(1 - E2))
MU_DEN = A * (1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256)
J1 = 3 * E1 / 2 - 27 * E1 ** 3 / 32
J2 = 21 * E1 ** 2 / 16 - 55 * E1 ** 4 / 32
J3 = 151 * E1 ** 3 / 96
J4 = 1097 * E1 ** 4 / 512


def utm_to_lonlat(x, y, zone):
    lon0 = math.radians(zone * 6 - 183)
    mu = (y / K0) / MU_DEN
    phi1 = mu + J1 * math.sin(2 * mu) + J2 * math.sin(4 * mu) + J3 * math.sin(6 * mu) + J4 * math.sin(8 * mu)
    s, c = math.sin(phi1), math.cos(phi1)
    t = math.tan(phi1)
    C1 = EP2 * c * c
    T1 = t * t
    w = 1 - E2 * s * s
    N1 = A / math.sqrt(w)
    R1 = A * (1 - E2) / (w ** 1.5)
    D = (x - 500000.0) / (N1 * K0)
    D2 = D * D
    lat = phi1 - (N1 * t / R1) * (
        D2 / 2
        - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * D2 * D2 / 24
        + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * D2 * D2 * D2 / 720
    )
    lon = lon0 + (
        D
        - (1 + 2 * T1 + C1) * D2 * D / 6
        + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * D2 * D2 * D / 120
    ) / c
    return [round(math.degrees(lon), 6), round(math.degrees(lat), 6)]


def utm29_to_lonlat(x, y):
    return utm_to_lonlat(x, y, 29)


# ---------------------------------------------------------------------
# Lectura del GML de edificios
# ---------------------------------------------------------------------
END_TAG = "</bu-ext2d:Building>"
RE_SRS = re.compile(r'srsName="[^"]*EPSG::(\d+)"')
RE_PATCH = re.compile(r"<gml:(PolygonPatch|Polygon)\b.*?</gml:\1>", re.S)
RE_EXTERIOR = re.compile(r"<gml:exterior>.*?<gml:posList[^>]*>(.*?)</gml:posList>", re.S)
RE_INTERIOR = re.compile(r"<gml:interior>.*?<gml:posList[^>]*>(.*?)</gml:posList>", re.S)
RE_REF = re.compile(r"<base:localId>(.*?)</base:localId>")
RE_YEAR = re.compile(r"<bu-core2d:beginning>(\d{4})")
RE_COND = re.compile(r"<bu-core2d:conditionOfConstruction>(.*?)</bu-core2d:conditionOfConstruction>")
RE_USE = re.compile(r"<bu-ext2d:currentUse>(.*?)</bu-ext2d:currentUse>")
RE_DW = re.compile(r"<bu-ext2d:numberOfDwellings>(\d+)</bu-ext2d:numberOfDwellings>")


def iter_blocks(chunks):
    """Recorre el GML a trozos y va dando cada <bu-ext2d:Building>…</…>
    sin cargar el fichero entero en memoria (Madrid pesa ~1 GB)."""
    buf = ""
    for chunk in chunks:
        buf += chunk
        while True:
            e = buf.find(END_TAG)
            if e < 0:
                break
            s = buf.rfind("<bu-ext2d:Building ", 0, e)
            if s >= 0:
                yield buf[s:e + len(END_TAG)]
            buf = buf[e + len(END_TAG):]
        # no dejar crecer el buffer con lo que hay antes del próximo edificio
        s = buf.find("<bu-ext2d:Building ")
        if s > 0:
            buf = buf[s:]


def building_feature(b, zone):
    def ring(poslist):
        v = poslist.split()
        return [utm_to_lonlat(float(v[i]), float(v[i + 1]), zone) for i in range(0, len(v) - 1, 2)]

    polys = []
    for pm in RE_PATCH.finditer(b):
        p = pm.group(0)
        ext = RE_EXTERIOR.search(p)
        if not ext:
            continue
        polys.append([ring(ext.group(1))] + [ring(r) for r in RE_INTERIOR.findall(p)])
    if not polys:
        return None
    r = RE_REF.search(b)
    y = RE_YEAR.search(b)
    year = int(y.group(1)) if y else None
    c = RE_COND.search(b)
    u = RE_USE.search(b)
    d = RE_DW.search(b)
    props = {
        "ref": r.group(1) if r else None,
        "year": year if year and year > 1000 else None,
        "cond": c.group(1) if c else "-",
        "use": u.group(1) if u else "desconocido",
        "dw": int(d.group(1)) if d else 0,
    }
    return {"type": "Feature", "properties": props,
            "geometry": {"type": "MultiPolygon", "coordinates": polys}}


def parse_buildings(gml_text, zone=29):
    """Versión en memoria (la usa build_edificios_wfs.py)."""
    for b in iter_blocks([gml_text]):
        f = building_feature(b, zone)
        if f:
            yield f


# ---------------------------------------------------------------------
# Estadística por municipio (para la capa de colores)
# ---------------------------------------------------------------------
BANDS = [("A1950", 1950), ("A1950_1959", 1960), ("A1960_1969", 1970), ("A1970_1979", 1980),
         ("A1980_1989", 1990), ("A1990_1999", 2000), ("A2000_2009", 2010), ("A2010", 10 ** 9)]


class Stats:
    def __init__(self):
        self.counts = {k: 0 for k, _ in BANDS}
        self.n = 0
        self.total = 0
        self.year_sum = 0

    def add(self, year):
        self.n += 1
        if year is None:
            return
        self.total += 1
        self.year_sum += year
        for k, lim in BANDS:
            if year < lim:
                self.counts[k] += 1
                break

    def merge(self, other):
        for k in self.counts:
            self.counts[k] += other.get("counts", {}).get(k, 0)
        self.n += other.get("n", 0)
        self.total += other.get("total", 0)
        self.year_sum += (other.get("avg_year") or 0) * other.get("total", 0)

    def as_dict(self):
        return {"n": self.n, "counts": self.counts, "total": self.total,
                "avg_year": round(self.year_sum / self.total, 1) if self.total else None}


# ---------------------------------------------------------------------
# Emparejar municipio del Catastro con su código INE
# ---------------------------------------------------------------------
def norm(name):
    s = unicodedata.normalize("NFD", name.lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return re.sub(r"[^a-z0-9]", "", s)


def name_keys(name):
    """'Alicante/Alacant' y 'Coruña, A' -> varias formas normalizadas."""
    keys = set()
    for part in re.split(r"[/]", name):
        part = part.strip()
        keys.add(norm(part))
        m = re.match(r"^(.*),\s*(\S+)$", part)  # 'Coruña, A' -> 'A Coruña'
        if m:
            keys.add(norm(m.group(2) + " " + m.group(1)))
            keys.add(norm(m.group(1)))
        # sin artículo inicial: 'EL RAFOL DE SALEM' = 'Ràfol de Salem'
        m = re.match(r"^(el|la|los|las|l|els|les|o|a|os|as|s|sa|ses|es)\s+(.+)$", part, re.I)
        if m:
            keys.add(norm(m.group(2)))
    return keys


def point_in_ring(pt, rg):
    inside = False
    j = len(rg) - 1
    for i in range(len(rg)):
        xi, yi = rg[i]
        xj, yj = rg[j]
        if (yi > pt[1]) != (yj > pt[1]) and pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def point_in_geom(pt, geom):
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    for poly in polys:
        if point_in_ring(pt, poly[0]) and not any(point_in_ring(pt, h) for h in poly[1:]):
            return True
    return False


def spatial_ine(sample_pts, munis):
    votes = {}
    for pt in sample_pts:
        for m in munis:
            x0, y0, x1, y1 = m["bbox"]
            if x0 <= pt[0] <= x1 and y0 <= pt[1] <= y1 and point_in_geom(pt, m["geometry"]):
                votes[m["ine"]] = votes.get(m["ine"], 0) + 1
                break
    return max(votes, key=votes.get) if votes else None


# ---------------------------------------------------------------------
def fetch(url, timeout=300):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def decode_xml(raw):
    enc = re.search(rb'encoding="([^"]+)"', raw[:200])
    return raw.decode(enc.group(1).decode() if enc else "utf-8")


def list_zips(provinces=None):
    top = decode_xml(fetch(TOP_FEED))
    feeds = re.findall(r'href="([^"]+atom_(\d+)\.xml)"', top)
    out = []
    for url, p in feeds:
        if provinces and p not in provinces:
            continue
        xml = decode_xml(fetch(url))
        for href in re.findall(r'href="([^"]+\.zip)"', xml):
            m = re.search(r"/(\d{5})-([^/]+)/A\.ES\.SDGC\.BU\.(\d{5})\.zip$", href)
            if m:
                out.append({"code": m.group(1), "name": m.group(2), "url": href})
    return out


def get_zip(item):
    path = os.path.join(CACHE_DIR, item["code"] + ".zip")
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        parts = urllib.parse.urlsplit(item["url"])
        url = urllib.parse.urlunsplit(parts._replace(path=urllib.parse.quote(parts.path)))
        data = None
        for attempt in range(3):
            try:
                data = fetch(url)
                if not data.startswith(b"PK"):
                    raise IOError("la respuesta no es un ZIP")
                break
            except Exception:
                if attempt == 2:
                    raise
        tmp = path + ".part"
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, path)
    return path


def process(item, keep_zip):
    """Descarga y convierte un ZIP a edificios/_tmp_<código>.geojson.
    Devuelve (stats, muestra de puntos para ubicarlo)."""
    path = get_zip(item)
    tmp_out = os.path.join(OUT_DIR, f"_tmp_{item['code']}.geojson")
    stats = Stats()
    sample = []
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n.endswith(".building.gml"))
        with z.open(name) as raw, open(tmp_out, "w", encoding="utf-8") as out:
            head = raw.read(1 << 16)
            m = RE_SRS.search(head.decode("iso-8859-1"))
            zone = int(m.group(1)) % 100 if m else 30

            def chunks():
                yield head.decode("iso-8859-1")
                while True:
                    c = raw.read(1 << 22)
                    if not c:
                        return
                    yield c.decode("iso-8859-1")

            out.write('{"type":"FeatureCollection","features":[')
            first = True
            for b in iter_blocks(chunks()):
                f = building_feature(b, zone)
                if not f:
                    continue
                out.write(("" if first else ",") + json.dumps(f, ensure_ascii=False, separators=(",", ":")))
                first = False
                stats.add(f["properties"]["year"])
                if stats.n % 97 == 1 and len(sample) < 60:
                    sample.append(f["geometry"]["coordinates"][0][0][0])
            out.write("]}")
    if not keep_zip:
        os.remove(path)
    return stats, sample, tmp_out


def append_geojson(dst, src):
    """Añade las features de src al final de dst (municipios fusionados)."""
    with open(src, encoding="utf-8") as fh:
        extra = fh.read()
    body = extra[extra.index("[") + 1: extra.rindex("]")]
    if not body:
        return
    with open(dst, "rb+") as fh:
        fh.seek(-2, os.SEEK_END)  # quitar ']}'
        fh.truncate()
        fh.seek(-1, os.SEEK_END)
        empty = fh.read(1) == b"["
        fh.write(((" " if empty else ",") + body + "]}").encode("utf-8"))


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--provinces", help="provincias del Catastro separadas por coma (p. ej. 15,27)")
    ap.add_argument("--only", help="códigos de municipio del Catastro separados por coma")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--keep-zips", action="store_true")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    os.makedirs(OUT_DIR, exist_ok=True)
    os.makedirs(CACHE_DIR, exist_ok=True)
    for fn in os.listdir(OUT_DIR):  # restos de una ejecución cortada
        if fn.startswith("_tmp_"):
            os.remove(os.path.join(OUT_DIR, fn))
    for fn in os.listdir(CACHE_DIR):
        if fn.endswith(".part"):
            os.remove(os.path.join(CACHE_DIR, fn))
    munis = load_municipios()
    names = {m["ine"]: m["name"] for m in munis}
    by_name = {}
    for m in munis:
        for k in name_keys(m["name"]):
            by_name.setdefault((m["ine"][:2], k), m["ine"])

    index_path = os.path.join(OUT_DIR, "index.json")
    index = {}
    if os.path.exists(index_path):
        with open(index_path, encoding="utf-8") as fh:
            index = json.load(fh)
    done_codes = {c for v in index.values() if v.get("catastro") != "wfs"
                  for c in v.get("catastro", "").split(",") if c}

    items = list_zips(set(args.provinces.split(",")) if args.provinces else None)
    if args.only:
        wanted = set(args.only.split(","))
        items = [i for i in items if i["code"] in wanted]
    if not args.force:
        items = [i for i in items if i["code"] not in done_codes]
    print(f"{len(items)} municipios a procesar", flush=True)

    lock = threading.Lock()
    failed = []
    done = 0
    redone = set()  # INE escritos de nuevo en esta ejecución

    def save_index():
        tmp = index_path + ".part"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(dict(sorted(index.items())), fh, ensure_ascii=False, indent=1)
        # OneDrive, el antivirus o el servidor web pueden tener index.json
        # abierto un instante: Windows deniega el reemplazo. Reintentar.
        for attempt in range(30):
            try:
                os.replace(tmp, index_path)
                return
            except PermissionError:
                time.sleep(1 + attempt)
        print("AVISO: no se pudo actualizar index.json (se reintentará con el siguiente municipio)", flush=True)

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(process, it, args.keep_zips): it for it in items}
        for fut in as_completed(futs):
            it = futs[fut]
            done += 1
            try:
                stats, sample, tmp_out = fut.result()
            except Exception as e:
                failed.append((it["code"], it["name"], repr(e)))
                print(f"[{done}/{len(items)}] ERROR {it['code']} {it['name']}: {e}", flush=True)
                continue
            ine = None
            for k in name_keys(it["name"]):
                ine = by_name.get((it["code"][:2], k))
                if ine:
                    break
            how = "nombre"
            if ine is None:
                ine = spatial_ine(sample, munis)
                how = "espacial"
            if ine is None:
                failed.append((it["code"], it["name"], "sin INE"))
                print(f"[{done}/{len(items)}] SIN INE {it['code']} {it['name']}", flush=True)
                os.remove(tmp_out)
                continue
            with lock:
                dst = os.path.join(OUT_DIR, f"{ine}.geojson")
                prev = index.get(ine)
                # Varios ZIP del Catastro al mismo INE (municipios fusionados):
                # se suman en vez de pisarse.
                merge = prev and os.path.exists(dst) and (
                    ine in redone or (prev.get("catastro") not in (None, "wfs")
                                      and it["code"] not in prev["catastro"].split(",")))
                if merge:
                    append_geojson(dst, tmp_out)
                    os.remove(tmp_out)
                    stats.merge(prev)
                    codes = sorted(set(prev["catastro"].split(",")) | {it["code"]})
                else:
                    os.replace(tmp_out, dst)
                    codes = [it["code"]]
                redone.add(ine)
                index[ine] = {"name": names.get(ine, it["name"]), "file": f"./edificios/{ine}.geojson",
                              "catastro": ",".join(codes), **stats.as_dict()}
                save_index()
            print(f"[{done}/{len(items)}] {it['code']} {it['name']} -> INE {ine} ({how}), "
                  f"{stats.n} edificios", flush=True)

    print(f"\nHecho. {len(index)} municipios con detalle.")
    if failed:
        print("Fallidos (relanza el script para reintentarlos):", *failed, sep="\n  ")


if __name__ == "__main__":
    main()
