# ¿Cuándo se construyó España?

Web con mapa interactivo de la edad de cada edificio de España: los ~13
millones de edificios del Catastro, coloreados según su año de construcción,
con estadísticas por municipio, provincia y comunidad. En galego, castellano
e inglés.

**Web:** <https://iagofrenandez.github.io/cuando-se-construyo-espana/>

Es una web estática (HTML, CSS y JavaScript, sin servidor ni base de datos):
funciona tal cual en GitHub Pages.

## Estructura

| Ruta | Qué es |
|---|---|
| `index.html` | La página |
| `js/app.js` | Mapa (Leaflet), buscador y carga de edificios |
| `js/stats.js` | Apartado de estadísticas |
| `js/datos.js` | Apartado de datos (descargas por municipio) |
| `datos/` | Tablas de estadísticas en CSV y JSON |
| `js/i18n.js` | Textos en los tres idiomas |
| `css/styles.css` | Estilos |
| `img/iconos/` | Iconos de tipo de edificio |
| `web/municipios.json` | Lo que carga el mapa: polígono y estadística de cada municipio, en formato compacto |
| `web/usos.json` | Edificios por uso y década (se carga al llegar a Estadística) |
| `espana_overview.geojson` | Polígono de cada municipio con su estadística, en GeoJSON (para descargar) |
| `edificios/index.json`, `edificios/usos.json` | Ficheros de trabajo de los scripts (la web no los carga) |
| `edificios/<INE>.json.gz` | Edificios de cada municipio (formato compacto, ver `scripts/compactar_edificios.py`) |
| `scripts/` | Scripts en Python que generan los datos |

## Datos

Todo se puede descargar desde el apartado «Datos» de la web, o directamente
desde estas URLs (fijas; base: `https://iagofrenandez.github.io/cuando-se-construyo-espana/`):

| URL | Contenido |
|---|---|
| `datos/municipios.csv` · `.json` | Una fila por municipio (8.131) |
| `datos/provincias.csv` · `.json` | Una fila por provincia (52) |
| `datos/comunidades.csv` · `.json` | Una fila por comunidad (19) |
| `espana_overview.geojson` | Polígono de cada municipio con su estadística |
| `edificios/index.json` | Lista de municipios: nombre, fichero y estadística |
| `edificios/<INE>.json.gz` | Edificios de un municipio (formato compacto, abajo) |

CSV en UTF-8 (con BOM), separado por comas y con punto decimal. Columnas:

- `ine`, `name`, `province_code`, `province`, `region`
- `source`, `source_date`: catastro de origen y fecha de sus datos
- `buildings`, `buildings_known_year`, `avg_year`
- `pre_1950`, `y1950_1959` … `y2010_plus`: edificios por década
- `dwellings`: viviendas
- `residential`, `agriculture`, `industrial`, `office`, `retail`,
  `public_services`, `ancillary`, `unknown`: edificios por uso, y
  `<uso>_avg_year` su año medio

```python
import pandas as pd
df = pd.read_csv("https://iagofrenandez.github.io/cuando-se-construyo-espana/datos/municipios.csv",
                 dtype={"ine": str, "province_code": str})
```

### Formato compacto de los edificios (`edificios/<INE>.json.gz`)

JSON comprimido con gzip:

```
{"v": 1, "cond": [...], "use": [...], "f": [[ref, year, cond, use, dwellings, polys], ...]}
```

- `cond` y `use` son índices en las listas `cond` y `use` del propio fichero.
  Usos: `1_residential`, `2_agriculture`, `3_industrial`, `4_1_office`,
  `4_2_retail`, `4_3_publicServices`, `5_ancillary`, `desconocido`.
  Estados: `functional`, `declined`, `ruin`, `demolished` (`-` = sin dato).
- `year`: 0 si no se conoce.
- `polys`: lista de polígonos, cada uno lista de anillos, cada anillo una
  lista plana `[x, y, x, y, ...]` de enteros (grados × 10⁶, WGS84) **en
  diferencias**: cada número se suma al anterior, y la cuenta sigue a lo
  largo de todo el fichero. El anillo no repite el primer punto al final.

Lector en Python: `read_compact()` en `scripts/compactar_edificios.py`; en
JavaScript, `decodeCompact()` en `js/app.js`. Desde la web también se puede
descargar cada municipio ya convertido a CSV o GeoJSON.

## Verla en local

El navegador no deja leer los datos si se abre `index.html` con doble clic.
Hay que servir la carpeta: doble clic en `abrir_mapa.bat` (Windows) o

```
python scripts/serve.py 8000
```

y abrir <http://127.0.0.1:8000/>.

## Actualizar los datos

Necesita Python 3 (sin librerías externas). En este orden:

```
python scripts/build_edificios.py          # DG del Catastro (todo menos País Vasco y Navarra)
python scripts/build_edificios_foral.py    # Bizkaia, Gipuzkoa, Álava y Navarra
python scripts/build_edificios_wfs.py      # Vigo, Baiona, Gondomar y Nigrán (no están en la descarga masiva)
python scripts/compactar_edificios.py      # .geojson -> .json.gz
python scripts/build_overview.py           # vista general por municipio
python scripts/completar_estadisticas.py   # siempre después de build_overview.py
python scripts/build_usos.py
python scripts/build_datos.py              # tablas de datos/ (cambiar en él las fechas)
python scripts/build_web.py                # ficheros compactos que carga la web (web/)
```

Los `.geojson` intermedios y las cachés de descarga no se suben (`.gitignore`).
Tras actualizar, cambiar las fechas de «Última actualización» en `index.html`.

## Licencia

- **Código** (HTML, CSS, JavaScript y scripts): [MIT](LICENSE).
- **Datos** (`edificios/`, `espana_overview.geojson`, `galicia_overview.geojson`):
  no están bajo la licencia MIT, sino bajo la de cada fuente, abajo.

## Fuentes y licencias de los datos

- **Edificios:** © Dirección General del Catastro (CC BY 4.0) ·
  ©Bizkaiko Foru Aldundia · © Gipuzkoako Foru Aldundia (CC BY-SA 4.0) ·
  © Arabako Foru Aldundia / Diputación Foral de Álava (CC BY 4.0) ·
  Información geográfica propiedad del Gobierno de Navarra (CC BY 4.0)
- **Límites municipales:** © Instituto Geográfico Nacional, ign.es (CC BY 4.0)
- **Mapa de calles:** Powered by Esri. Sources: Esri, HERE, Garmin, USGS,
  Intermap, INCREMENT P, NRCan, Esri Japan, METI, Esri China (Hong Kong),
  Esri Korea, Esri (Thailand), NGCC, © OpenStreetMap contributors, and the
  GIS User Community
- **Buscador:** © colaboradores de OpenStreetMap (ODbL), vía Nominatim y
  Photon · CartoCiudad © Instituto Geográfico Nacional (CC BY 4.0)

Los datos de edificios se han transformado (año medio y recuentos por
municipio y década, y conversión de formato). Los datos derivados de
Gipuzkoa se comparten con la misma licencia, CC BY-SA 4.0.
