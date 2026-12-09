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
| `js/i18n.js` | Textos en los tres idiomas |
| `css/styles.css` | Estilos |
| `img/iconos/` | Iconos de tipo de edificio |
| `espana_overview.geojson` | Un polígono por municipio con su año medio (vista general) |
| `edificios/index.json` | Lista de municipios y sus estadísticas |
| `edificios/usos.json` | Edificios por uso y década, por municipio |
| `edificios/<INE>.json.gz` | Edificios de cada municipio (formato compacto, ver `scripts/compactar_edificios.py`) |
| `scripts/` | Scripts en Python que generan los datos |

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
