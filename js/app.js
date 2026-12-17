// ---------------------------------------------------------------------
// Paleta secuencial marrón (un solo tono, de claro = antiguo a oscuro = reciente).
// Misma escala para el detalle de los edificios y para el agregado por municipio.
// ---------------------------------------------------------------------
// Los textos salen de i18n.js (t()); los "get" se recalculan en el idioma actual.
const bins = [
  { max: 1900, get label() { return t("bin.pre1900"); }, color: "#e6cfa6" },
  { max: 1930, label: "1900–1929",                       color: "#d6b585" },
  { max: 1950, label: "1930–1949",                       color: "#c49b66" },
  { max: 1970, label: "1950–1969",                       color: "#ad7f4b" },
  { max: 1990, label: "1970–1989",                       color: "#926337" },
  { max: 2010, label: "1990–2009",                       color: "#744a27" },
  { max: Infinity, get label() { return t("bin.now"); }, color: "#53331a" },
];
const NO_DATA_COLOR = "#c2c2c2";
const ERROR_COLOR = "#b3261e";   // rojo de sello (mensajes de error y marcador del buscador)

function colorForYear(year) {
  if (year === null || year === undefined) return NO_DATA_COLOR;
  for (const b of bins) if (year < b.max) return b.color;
  return bins[bins.length - 1].color;
}

// Objeto { clave: texto traducido }: cada valor se lee en el idioma actual.
function translatedLabels(keys, prefix, overrides = {}) {
  const o = {};
  for (const k of keys) {
    Object.defineProperty(o, k, { enumerable: true, get: () => t(overrides[k] || prefix + k) });
  }
  return o;
}

const USE_LABELS = translatedLabels(
  ["1_residential", "2_agriculture", "3_industrial", "4_1_office", "4_2_retail", "4_3_publicServices", "5_ancillary", "desconocido"],
  "use.");

// Icono de cada tipo de edificio. Son PROVISIONALES: para cambiarlos,
// sustituye los ficheros de img/iconos/ por los tuyos con el mismo nombre
// (o cambia aquí la ruta, p. ej. a un .png). Se ven a ICON_SIZE píxeles.
const USE_ICONS = {
  "1_residential": "./img/iconos/residencial.svg",
  "2_agriculture": "./img/iconos/agrario.svg",
  "3_industrial": "./img/iconos/industrial.svg",
  "4_1_office": "./img/iconos/oficinas.svg",
  "4_2_retail": "./img/iconos/comercial.svg",
  "4_3_publicServices": "./img/iconos/servicios.svg",
  "5_ancillary": "./img/iconos/anexos.svg",
  "desconocido": "./img/iconos/sin_clasificar.svg",
};
const ICON_SIZE = 18;
const ICONS_MIN_ZOOM = 17;   // por debajo hay demasiados edificios en pantalla
const ICONS_MAX = 2500;      // tope de iconos a la vez, por rendimiento
const useIcons = {};         // uso -> L.icon (se crean una vez)
for (const [use, url] of Object.entries(USE_ICONS)) {
  useIcons[use] = L.icon({ iconUrl: url, iconSize: [ICON_SIZE, ICON_SIZE], className: "use-icon" });
}
function iconForUse(use) { return useIcons[use] || useIcons["desconocido"]; }

const COND_LABELS = translatedLabels(["functional", "declined", "ruin", "demolished", "-"], "cond.", { "-": "nodata" });

// Bandas de antigüedad del desglose por municipio. Se calculan a partir
// de los propios edificios del Catastro (INSPIRE), en
// scripts/build_edificios.py y scripts/build_overview.py.
// [clave, rango]; la primera y la última llevan texto, que se traduce.
const BAND_LABELS = [
  ["A1950", null],
  ["A1950_1959", "1950–1959"],
  ["A1960_1969", "1960–1969"],
  ["A1970_1979", "1970–1979"],
  ["A1980_1989", "1980–1989"],
  ["A1990_1999", "1990–1999"],
  ["A2000_2009", "2000–2009"],
  ["A2010", null],
];
function bandLabel(key) {
  const b = BAND_LABELS.find(([k]) => k === key);
  return b && b[1] ? b[1] : t("band." + key);
}

// Registro de municipios con detalle edificio a edificio: código INE ->
// { name, file, n }. Se lee de edificios/index.json, que genera
// scripts/build_edificios.py (un GeoJSON por municipio en edificios/).
let BUILDING_DATASETS = {};

// ---------------------------------------------------------------------
// Mapa base. Vista inicial: toda España.
// ---------------------------------------------------------------------
const map = L.map("map", {
  zoomControl: true,
  preferCanvas: true,
  renderer: L.canvas({ padding: 0.5 }),
  minZoom: 5,
  maxZoom: 19,
}).setView([39.8, -3.7], 6);

// Las fichas (popups) se ajustan, cada vez que se abren, a la parte del
// mapa que se ve de verdad: sin la que tapa la barra superior fija ni la
// que queda fuera de la pantalla. Así la X de cerrar siempre está a la
// vista, sea cual sea el tamaño de la pantalla; si el contenido no cabe,
// se desplaza dentro de la ficha.
const topbarEl = document.querySelector(".topbar");
function visibleMapArea() {
  const box = map.getContainer().getBoundingClientRect();
  const headerBottom = topbarEl ? topbarEl.getBoundingClientRect().bottom : 0;
  const hiddenTop = Math.max(0, Math.min(box.height, headerBottom - box.top));
  const hiddenBottom = Math.max(0, Math.min(box.height, box.bottom - window.innerHeight));
  return { box, headerBottom, hiddenTop, hiddenBottom, height: box.height - hiddenTop - hiddenBottom };
}
function fitPopup(popup) {
  let v = visibleMapArea();
  // Si apenas se ve el mapa, se desplaza la página para que se vea entero
  // (o todo lo que quepa) bajo la barra superior.
  if (v.height < 260) {
    window.scrollBy(0, v.box.top - v.headerBottom - 4);
    v = visibleMapArea();
  }
  const o = popup.options;
  // maxWidth es el ancho del texto: a la ficha entera se le suman sus
  // márgenes interiores (más a la derecha, por la X), y luego queda el
  // mismo hueco SIDE a cada lado del mapa.
  const SIDE = 12;
  const content = popup.getElement() && popup.getElement().querySelector(".leaflet-popup-content");
  const cs = content ? getComputedStyle(content) : null;
  const inner = cs ? parseFloat(cs.marginLeft) + parseFloat(cs.marginRight) + 2 : 50;
  o.maxWidth = Math.max(140, Math.min(300, v.box.width - inner - 2 * SIDE));
  o.maxHeight = Math.max(140, v.height - 70); // 70: punta de la ficha y márgenes
  o.autoPanPaddingTopLeft = L.point(SIDE, v.hiddenTop + 10);
  o.autoPanPaddingBottomRight = L.point(SIDE, v.hiddenBottom + 10);
  popup.update(); // recoloca la ficha y mueve el mapa con los nuevos límites
}
map.on("popupopen", (e) => {
  map.getContainer().classList.add("popup-open"); // en el móvil oculta el zoom (CSS)
  fitPopup(e.popup);
});
map.on("popupclose", () => map.getContainer().classList.remove("popup-open"));

// Créditos del mapa: en el móvil se muestran en una línea (CSS) y se
// despliegan enteros al tocarlos (los enlaces siguen funcionando).
const attributionEl = map.attributionControl.getContainer();
attributionEl.addEventListener("click", (e) => {
  if (!e.target.closest("a")) attributionEl.classList.toggle("is-open");
});

// ---------------------------------------------------------------------
// Mapa de calles de fondo, cargado en directo del servidor de Esri
// (World Street Map): pide las tiles del zoom y la zona que se ven en
// cada momento, así que es nítido en cualquier municipio y a cualquier
// zoom. Necesita conexión a internet (como Leaflet, que viene de una CDN).
// ---------------------------------------------------------------------
const streetsLayer = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
  minZoom: 5,
  maxZoom: 19,
  maxNativeZoom: 19,
  tileSize: 256,
  // Atribución mínima en el propio mapa (la completa, con licencias, está en el pie de la página).
  attribution: 'Powered by <a href="https://www.esri.com">Esri</a> | Esri, HERE, Garmin, USGS, Intermap, INCREMENT P, NRCan, Esri Japan, METI, Esri China (Hong Kong), Esri Korea, Esri (Thailand), NGCC, © OpenStreetMap contributors, and the GIS User Community',
}).addTo(map);

// Vista satélite: ortofoto PNOA del IGN (máxima actualidad), WMTS en la
// misma rejilla de teselas que usa Leaflet. Sólo cubre España.
const satelliteLayer = L.tileLayer(
  "https://www.ign.es/wmts/pnoa-ma?request=GetTile&service=WMTS&VERSION=1.0.0&Layer=OI.OrthoimageCoverage" +
  "&Style=default&Format=image/jpeg&TileMatrixSet=GoogleMapsCompatible&TileMatrix={z}&TileRow={y}&TileCol={x}", {
    minZoom: 5,
    maxZoom: 19,
    maxNativeZoom: 19,
    attribution: 'Ortofoto PNOA © <a href="https://www.ign.es">IGN</a> (CC BY 4.0)',
  });

// ---------------------------------------------------------------------
// Parcelas (lindes de fincas y terrenos): mapas oficiales (WMS INSPIRE) de
// cada catastro. Se pide UNA imagen por catastro para toda la vista, no
// teselas: el servicio de la DG del Catastro pone su marca de agua en cada
// imagen y con teselas saldría repetida por todo el mapa. Los forales sólo
// se piden si la vista toca su territorio (cajas aproximadas); de ellos se
// piden sólo las lindes, sin números de parcela.
// ---------------------------------------------------------------------
const PARCELS_MIN_ZOOM = 15;
const PARCEL_SERVICES = [
  { id: "dg", url: "https://ovc.catastro.meh.es/cartografia/INSPIRE/spadgcwms.aspx",
    layers: "CP.CadastralParcel", styles: "", box: null },
  { id: "navarra", url: "https://inspire.navarra.es/services/CP/wms",
    layers: "CP:CadastralParcel", styles: "CP.CadastralParcel.BoundariesOnly", box: [-2.51, 41.90, -0.72, 43.32] },
  { id: "bizkaia", url: "https://geo.bizkaia.eus/arcgisserverinspire/rest/services/Catastro/Annex1/MapServer/exts/InspireView/service",
    layers: "CP.CadastralParcel", styles: "CP.CadastralParcel.BoundariesOnly", box: [-3.46, 42.98, -2.41, 43.46] },
  { id: "gipuzkoa", url: "https://b5m.gipuzkoa.eus/inspire/wms/gipuzkoa_wms",
    layers: "cp.CadastralParcel", styles: "CP.CadastralParcel.BoundariesOnly", box: [-2.61, 42.89, -1.72, 43.41] },
  { id: "araba", url: "https://geo.araba.eus/WMS_INSPIRE_CP",
    layers: "CP.CadastralParcel", styles: "CP.CadastralParcel.BoundariesOnly", box: [-3.30, 42.47, -2.23, 43.22] },
];
map.createPane("parcels"); // encima de edificios y municipios; no captura clics
map.getPane("parcels").style.zIndex = 450;
map.getPane("parcels").style.pointerEvents = "none";

let parcelsOn = false;
const parcelImages = new Map(); // id -> L.ImageOverlay visible
let parcelsRequest = 0;

function wmsUrl(s, bounds, w, h) {
  const crs = map.options.crs;
  const sw = crs.project(bounds.getSouthWest()), ne = crs.project(bounds.getNorthEast());
  return `${s.url}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${encodeURIComponent(s.layers)}` +
    `&STYLES=${encodeURIComponent(s.styles)}&SRS=EPSG:3857&BBOX=${sw.x},${sw.y},${ne.x},${ne.y}` +
    `&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/png&TRANSPARENT=true`;
}

// El servidor de la DG del Catastro tarda ~3,5 s en cada petición, sea
// del tamaño que sea. Para que en el móvil no se haga eterno:
//  - se pide a resolución normal (no al doble en pantallas de alta
//    densidad: en ciudad pasa de ~8,6 s a ~3,8 s, y pesa menos de la mitad);
//  - se pide un margen alrededor de lo que se ve (PARCELS_PAD por lado):
//    al mover el mapa un poco no hace falta pedir nada;
//  - una petición que se queda vieja se cancela (no se sigue descargando).
const PARCELS_PAD = 0.25;
const parcelPending = new Map(); // id -> L.ImageOverlay cargando
let parcelsLoaded = null; // { bounds, zoom, ids } de lo que hay (o se está pidiendo)

function dropOverlay(img) {
  img.off("load error"); // antes de cancelar: quitar el src dispara "error"
  const el = img.getElement();
  if (el && el.hasAttribute("src")) el.removeAttribute("src"); // cancela la descarga
  map.removeLayer(img);
}

function clearParcels() {
  for (const img of parcelImages.values()) map.removeLayer(img);
  for (const img of parcelPending.values()) dropOverlay(img);
  parcelImages.clear();
  parcelPending.clear();
  parcelsLoaded = null;
  updateLayersHint();
}

function updateParcels() {
  if (!parcelsOn || map.getZoom() < PARCELS_MIN_ZOOM) { clearParcels(); return; }
  const view = map.getBounds();
  const zoom = map.getZoom();
  const wanted = PARCEL_SERVICES.filter((s) => !s.box ||
    view.intersects(L.latLngBounds([s.box[1], s.box[0]], [s.box[3], s.box[2]])));
  const ids = wanted.map((s) => s.id).join();
  // Lo que se ve sigue dentro de lo ya pedido: no hay nada que hacer.
  if (parcelsLoaded && parcelsLoaded.zoom === zoom && parcelsLoaded.ids === ids &&
      parcelsLoaded.bounds.contains(view)) { updateLayersHint(); return; }

  const req = ++parcelsRequest;
  const bounds = view.pad(PARCELS_PAD);
  const size = map.getSize().multiplyBy(1 + 2 * PARCELS_PAD);
  const f = Math.min(1, 2048 / Math.max(size.x, size.y)); // límite habitual de los WMS
  const w = Math.round(size.x * f), h = Math.round(size.y * f);
  parcelsLoaded = { bounds, zoom, ids };

  for (const img of parcelPending.values()) dropOverlay(img);
  parcelPending.clear();
  for (const [id, img] of parcelImages) {
    if (!wanted.some((s) => s.id === id)) { map.removeLayer(img); parcelImages.delete(id); }
  }
  for (const s of wanted) {
    // La imagen nueva se pone encima y la vieja se quita cuando la nueva ha
    // cargado: así no parpadea al mover el mapa.
    const img = L.imageOverlay(wmsUrl(s, bounds, w, h), bounds, { pane: "parcels", className: "parcels-img", interactive: false });
    parcelPending.set(s.id, img);
    const done = (ok) => {
      if (req !== parcelsRequest || parcelPending.get(s.id) !== img) { dropOverlay(img); return; }
      parcelPending.delete(s.id);
      if (ok) {
        const old = parcelImages.get(s.id);
        if (old) map.removeLayer(old);
        parcelImages.set(s.id, img);
      } else {
        map.removeLayer(img);
        if (parcelsLoaded) parcelsLoaded = null; // reintentar en el próximo movimiento
      }
      updateLayersHint();
    };
    img.once("load", () => done(true));
    img.once("error", () => done(false));
    img.addTo(map);
  }
  updateLayersHint();
}
map.on("moveend", updateParcels);

// Control propio (con el estilo de la web y traducido): Calles / Satélite
// y la casilla de parcelas.
const LayersControl = L.Control.extend({
  options: { position: "topleft" },
  onAdd() {
    const div = L.DomUtil.create("div", "leaflet-control layers-box");
    div.setAttribute("role", "group");
    div.innerHTML =
      '<div class="layers-base">' +
      '<button type="button" data-base="streets" aria-pressed="true"></button>' +
      '<button type="button" data-base="satellite" aria-pressed="false"></button></div>' +
      '<label class="layers-parcels"><input type="checkbox" id="parcels-toggle"> <span></span></label>' +
      '<div class="layers-hint" hidden></div>';
    L.DomEvent.disableClickPropagation(div);
    L.DomEvent.disableScrollPropagation(div);
    div.querySelectorAll("[data-base]").forEach((b) => b.addEventListener("click", () => setBase(b.dataset.base)));
    div.querySelector("#parcels-toggle").addEventListener("change", (e) => {
      parcelsOn = e.target.checked;
      updateParcels();
    });
    return div;
  },
});
const layersBox = new LayersControl().addTo(map).getContainer();

function setBase(name) {
  const sat = name === "satellite";
  if (sat) { map.removeLayer(streetsLayer); satelliteLayer.addTo(map); }
  else { map.removeLayer(satelliteLayer); streetsLayer.addTo(map); }
  map.getContainer().classList.toggle("is-satellite", sat); // lindes en claro sobre la foto (CSS)
  layersBox.querySelectorAll("[data-base]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.base === name)));
}

function updateLayersHint() {
  const hint = layersBox.querySelector(".layers-hint");
  const far = parcelsOn && map.getZoom() < PARCELS_MIN_ZOOM;
  const loading = parcelsOn && !far && parcelPending.size > 0;
  hint.hidden = !(far || loading);
  hint.textContent = far ? t("layers.parcelsZoom") : loading ? t("layers.parcelsLoading") : "";
}

function renderLayersControl() {
  layersBox.setAttribute("aria-label", t("layers.aria"));
  layersBox.querySelector('[data-base="streets"]').textContent = t("layers.streets");
  layersBox.querySelector('[data-base="satellite"]').textContent = t("layers.satellite");
  layersBox.querySelector(".layers-parcels span").textContent = t("layers.parcels");
  updateLayersHint();
}
renderLayersControl();

// Parte de la atribución con texto propio (se cambia con el idioma).
let dataAttribution = "";
function updateDataAttribution() {
  if (dataAttribution) map.attributionControl.removeAttribution(dataAttribution);
  dataAttribution = `${t("attr.buildings")}: DG Catastro, ©Bizkaiko Foru Aldundia, Gipuzkoako Foru Aldundia, ` +
    `Arabako Foru Aldundia, Gobierno de Navarra | ${t("attr.bounds")}: IGN | <a href="#fuentes">${t("attr.licences")}</a>`;
  map.attributionControl.addAttribution(dataAttribution);
}
updateDataAttribution();

const statusEl = document.getElementById("status");
statusEl.textContent = t("status.loadingSpain");
const legendRows = document.getElementById("legend-rows");

function renderLegend() {
  legendRows.innerHTML = "";
  bins.forEach((b) => {
    const row = document.createElement("div");
    row.className = "legend-row";
    row.innerHTML = `<span class="legend-swatch" style="background:${b.color}"></span><span class="legend-label">${b.label}</span>`;
    legendRows.appendChild(row);
  });
  const noDataRow = document.createElement("div");
  noDataRow.className = "legend-row";
  noDataRow.innerHTML = `<span class="legend-swatch" style="background:${NO_DATA_COLOR}"></span><span class="legend-label">${t("nodata")}</span>`;
  legendRows.appendChild(noDataRow);

  const usesEl = document.getElementById("legend-uses");
  usesEl.innerHTML = "";
  for (const [use, label] of Object.entries(USE_LABELS)) {
    const row = document.createElement("div");
    row.className = "legend-row";
    row.innerHTML = `<img class="legend-icon" src="${USE_ICONS[use]}" alt="" width="16" height="16"><span class="legend-label">${label}</span>`;
    usesEl.appendChild(row);
  }

  // Escala de colores del apartado "Qué se ve"
  const scaleBar = document.getElementById("scale-bar");
  if (scaleBar) {
    scaleBar.innerHTML = [...bins.map((b) => [b.color, b.label]), [NO_DATA_COLOR, t("nodata")]]
      .map(([c, l]) => `<span class="scale-step"><i style="background:${c}"></i>${l}</span>`).join("");
  }
}
renderLegend();

// Cambio de idioma: volver a pintar lo que genera este fichero. Las fichas
// (popups) se generan al abrirse, así que basta con cerrar la abierta.
document.addEventListener("langchange", () => {
  renderLegend();
  updateDataAttribution();
  renderLayersControl();
  map.closePopup();
});

// ---------------------------------------------------------------------
// El mapa está dentro de una página que se desplaza: la rueda del ratón
// sólo hace zoom después de hacer clic en el mapa (si no, al bajar por la
// página el mapa "atraparía" el scroll). Se vuelve a desactivar sólo al
// hacer clic fuera del mapa.
// ---------------------------------------------------------------------
map.scrollWheelZoom.disable();
const wheelHint = document.getElementById("wheel-hint");
let wheelHintTimer = null;
map.getContainer().addEventListener("wheel", () => {
  if (map.scrollWheelZoom.enabled() || !wheelHint) return;
  wheelHint.hidden = false;
  clearTimeout(wheelHintTimer);
  wheelHintTimer = setTimeout(() => { wheelHint.hidden = true; }, 1500);
}, { passive: true });

// pointerdown (no click): así cuenta también empezar a arrastrar el mapa.
map.getContainer().addEventListener("pointerdown", () => {
  map.scrollWheelZoom.enable();
  if (wheelHint) wheelHint.hidden = true;
});
document.addEventListener("pointerdown", (ev) => {
  // La leyenda y el aviso de carga están en el mismo recuadro: cuentan como "dentro".
  if (!ev.target.closest(".map-box")) map.scrollWheelZoom.disable();
});

// Llevar el mapa a un municipio (desde los rankings de Estadísticas).
function verEnMapa(ine) {
  const f = muniFeatures.find((m) => m.props.ine === ine);
  document.getElementById("mapa").scrollIntoView({ behavior: "smooth", block: "start" });
  if (!f) return;
  const [x0, y0, x1, y1] = f.bbox;
  map.fitBounds([[y0, x0], [y1, x1]], { maxZoom: 14, padding: [20, 20] });
}

// ---------------------------------------------------------------------
// Point-in-polygon casero (ray casting), para saber qué municipio queda
// bajo el centro del mapa, sin cargar una librería de geometría. Con
// ~8.200 municipios se descarta antes por caja envolvente (bbox), que es
// lo que lo hace rápido.
// ---------------------------------------------------------------------
function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = ((yi > pt[1]) !== (yj > pt[1])) &&
      (pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}
function pointInPolygonCoords(pt, rings) {
  if (!pointInRing(pt, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) {
    if (pointInRing(pt, rings[k])) return false; // dentro de un agujero
  }
  return true;
}
function pointInGeometry(pt, geom) {
  if (geom.type === "Polygon") return pointInPolygonCoords(pt, geom.coordinates);
  if (geom.type === "MultiPolygon") return geom.coordinates.some((poly) => pointInPolygonCoords(pt, poly));
  return false;
}

// ---------------------------------------------------------------------
// Capa 1: agregado de los ~8.200 municipios de España (siempre cargada).
// País Vasco y Navarra vienen de sus catastros forales (ver
// scripts/build_edificios_foral.py), el resto de la DG del Catastro.
// El municipio que tenga detalle real cargado encima se deja casi
// transparente para que no choque visualmente.
// ---------------------------------------------------------------------
let muniFeatures = []; // { props, geometry, bbox }

function geomBBox(geom) {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of polys) for (const [x, y] of poly[0]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}
let choroplethLayer = null;

// cache: "no-cache": el navegador guarda los datos pero comprueba si han
// cambiado ("304 sin cambios" = no se vuelven a descargar), para que una
// actualización de los datos se vea sin esperar a que caduque su copia.
const DATA_FETCH = { cache: "no-cache" };

// web/municipios.json (scripts/build_web.py): polígono y estadística de
// cada municipio en formato compacto. De aquí salen el GeoJSON del mapa
// general y el índice de municipios con edificios (BUILDING_DATASETS).
function decodeMunicipios(c) {
  const S = c.scale;
  let px = 0, py = 0;
  const features = [], index = {};
  for (const [ine, name, flags, n, a10, cnt, polys] of c.m) {
    const coordinates = polys.map((rings) => rings.map((flat) => {
      const ring = [];
      for (let i = 0; i < flat.length; i += 2) {
        px += flat[i];
        py += flat[i + 1];
        ring.push([px / S, py / S]);
      }
      if (ring.length) ring.push(ring[0]);
      return ring;
    }));
    const counts = cnt ? Object.fromEntries(c.bands.map((k, i) => [k, cnt[i]])) : null;
    const total = cnt ? cnt.reduce((s, x) => s + x, 0) : 0;
    const avg_year = a10 ? a10 / 10 : null;
    const properties = { ine, name, counts, total, n, avg_year };
    if (flags & 1) properties.shared = true;  // sin catastro propio
    if (flags & 2) properties.foreign = true; // fuera de España
    if (coordinates.length) features.push({ type: "Feature", properties, geometry: { type: "MultiPolygon", coordinates } });
    if (flags & 4) index[ine] = { name, file: `./edificios/${ine}.json.gz`, n, total, avg_year, counts };
  }
  return { geojson: { type: "FeatureCollection", features }, index };
}
// Sin DATA_FETCH: así coincide con el <link rel="preload"> de index.html,
// que lo empieza a descargar antes que nada (GitHub Pages lo cachea 10 min).
const loadMunicipios = fetch("./web/municipios.json")
  .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
  .then(decodeMunicipios);
const loadIndex = loadMunicipios.then((d) => d.index).catch(() => ({})); // sin índice: sólo el agregado

// Edificios por uso (web/usos.json), sólo para el apartado Estadística:
// stats.js lo pide al acercarse a ese apartado, no al abrir la página.
let usosPromise = null;
function loadUsos() {
  if (!usosPromise) {
    usosPromise = fetch("./web/usos.json", DATA_FETCH)
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => {
        if (!c) return null;
        // -> { ine: { dw, u: { uso: [n, suma de años, con año, 8 décadas] } } }
        const out = {};
        for (const [ine, row] of Object.entries(c.m)) {
          const u = {};
          c.uses.forEach((k, i) => {
            const a = row[i + 1];
            if (!a) return;
            const bands = a.slice(2);
            const known = bands.reduce((s, x) => s + x, 0);
            u[k] = [a[0], (a[1] / 10) * known, known, ...bands];
          });
          out[ine] = { dw: row[0], u };
        }
        return out;
      })
      .catch(() => null);
  }
  return usosPromise;
}

Promise.all([loadMunicipios.then((d) => d.geojson), loadIndex])
  .then(([data, index]) => {
    BUILDING_DATASETS = index;
    muniFeatures = data.features.map((f) => ({ props: f.properties, geometry: f.geometry, bbox: geomBBox(f.geometry) }));
    choroplethLayer = L.geoJSON(data, {
      style: (feature) => {
        const p = feature.properties;
        const hidden = isAggregateDimmed(p);
        return {
          fillColor: colorForYear(p.avg_year),
          fillOpacity: hidden ? 0.1 : 0.8,
          color: "#191919",
          weight: 0.4,
          opacity: 0.5,
        };
      },
      onEachFeature: (feature, lyr) => {
        const p = feature.properties;
        // Función: la ficha se genera al abrirla, en el idioma de ese momento.
        lyr.bindPopup(() => {
          const rows = BAND_LABELS.map(([key]) => {
            const n = p.counts ? p.counts[key] : 0;
            const pct = p.total ? nf((n / p.total) * 100, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "0";
            return `<tr><td>${bandLabel(key)}</td><td>${nf(n)}</td><td class="muted">${pct}%</td></tr>`;
          }).join("");
          // Territorios mancomunados y similares (sin catastro propio) y Gibraltar:
          // ver scripts/completar_estadisticas.py
          if (p.foreign) return `<b>${p.name}</b><br><span class="muted">${t("popup.foreign")}</span>`;
          const note = p.shared ? `<span class="muted">${t(p.total ? "popup.shared" : "popup.sharedEmpty")}</span><br>` : "";
          return `<b>${p.name}</b><br>` + note +
            (p.avg_year ? t("popup.muniAvg", { y: Math.round(p.avg_year) }) + "<br>" : "") +
            (p.total
              ? `<span class="muted">${t("popup.muniKnown", { n: nf(p.total) })}</span><table>${rows}</table>`
              : (p.shared ? "" : `<span class="muted">${t("popup.muniNoData")}</span>`));
        });
        lyr.on("mouseover", function () { if (!isAggregateDimmed(feature.properties)) this.setStyle({ weight: 1.6, opacity: 0.9 }); });
        lyr.on("mouseout", function () { if (!isAggregateDimmed(feature.properties)) this.setStyle({ weight: 0.4, opacity: 0.5 }); });
      },
    }).addTo(map);
    statusEl.style.display = "none";
    // Enlace directo a una vista: index.html?c=43.31,-1.95,15 (lat,lon,zoom)
    const params = new URLSearchParams(location.search);
    const c = (params.get("c") || "").split(",").map(Number);
    if (c.length >= 2 && c.every(Number.isFinite)) map.setView([c[0], c[1]], c[2] || 15, { animate: false });
    if (params.get("c") || params.get("q")) document.getElementById("mapa").scrollIntoView({ block: "start" });
    updateBuildings(); // ya tenemos los límites: comprobar el municipio inicial
    // Enlace directo a una búsqueda: index.html?q=gran via 28 madrid
    const q = params.get("q");
    if (q) {
      searchInput.value = q;
      searchForm.requestSubmit();
    }
  })
  .catch((err) => {
    statusEl.textContent = t("status.errSpain") + err.message;
    statusEl.style.color = ERROR_COLOR;
  });

// ---------------------------------------------------------------------
// Capa 2: edificios reales, edificio a edificio, de TODOS los municipios
// que se ven en pantalla (no sólo el del centro: así, cerca de una
// frontera también se ven los edificios del municipio vecino). Se activa
// desde zoom BUILDINGS_MIN_ZOOM y sólo para municipios con detalle (ver
// BUILDING_DATASETS). Se cargan primero el del centro y luego los más
// cercanos, con un tope de municipios y de edificios a la vez para no
// colgar el navegador. Se guardan en memoria los últimos
// BUILDINGS_CACHE_MAX municipios para no re-descargar al ir y volver.
// ---------------------------------------------------------------------
const BUILDINGS_MIN_ZOOM = 12;
const MAX_VISIBLE_MUNIS = 8;            // municipios con edificios a la vez
const MAX_VISIBLE_BUILDINGS = 250000;   // y edificios en total (Madrid sólo ya son 124.000)
const BUILDINGS_CACHE_MAX = 10;
const buildingsCache = new Map(); // ine -> geojson, en orden de uso
const activeMunis = new Map();    // ine -> { layer: L.GeoJSON | null (cargando) }
const loadingNames = new Map();   // ine -> nombre, para el aviso de "Cargando…"

// El agregado de un municipio se aclara si sus edificios se están
// mostrando (o cargando) encima.
function isDetailActive(ine) {
  return ine !== null && activeMunis.has(ine);
}
// Las zonas sin catastro propio (mancomunados, Gibraltar…) también se
// aclaran a zoom de detalle: sus edificios, si los hay, vienen de los
// municipios vecinos y el relleno taparía las calles.
function isAggregateDimmed(p) {
  return isDetailActive(p.ine) ||
    ((p.shared || p.foreign) && map.getZoom() >= BUILDINGS_MIN_ZOOM);
}
let wasDetailZoom = false;

function municipioEnPunto(latlng) {
  const pt = [latlng.lng, latlng.lat];
  for (const f of muniFeatures) {
    const [x0, y0, x1, y1] = f.bbox;
    if (pt[0] < x0 || pt[0] > x1 || pt[1] < y0 || pt[1] > y1) continue;
    if (pointInGeometry(pt, f.geometry)) return f.props;
  }
  return null;
}

// ¿El municipio asoma en la pantalla? Por caja envolvente primero (rápido)
// y luego: algún vértice dentro de la vista, o algún punto de una rejilla
// de 6x6 sobre la vista dentro del municipio (cubre los casos en que un
// lado largo del polígono cruza la pantalla sin vértices dentro).
function muniInView(f, view) {
  const [x0, y0, x1, y1] = f.bbox;
  const w = view.getWest(), e = view.getEast(), s = view.getSouth(), n = view.getNorth();
  if (x1 < w || x0 > e || y1 < s || y0 > n) return false;
  if (x0 >= w && x1 <= e && y0 >= s && y1 <= n) return true; // cabe entero
  const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  for (const poly of polys) {
    for (const [x, y] of poly[0]) if (x >= w && x <= e && y >= s && y <= n) return true;
  }
  for (let i = 0; i <= 5; i++) {
    for (let j = 0; j <= 5; j++) {
      const pt = [w + (e - w) * i / 5, s + (n - s) * j / 5];
      if (pointInGeometry(pt, f.geometry)) return true;
    }
  }
  return false;
}

// Municipios con detalle que se ven, del centro hacia fuera, con los topes.
function municipiosVisibles() {
  const view = map.getBounds();
  const c = map.getCenter();
  const cands = [];
  for (const f of muniFeatures) {
    const ds = BUILDING_DATASETS[f.props.ine];
    if (!ds || !muniInView(f, view)) continue;
    const [x0, y0, x1, y1] = f.bbox;
    const dx = Math.max(x0 - c.lng, 0, c.lng - x1);
    const dy = Math.max(y0 - c.lat, 0, c.lat - y1);
    const inside = dx === 0 && dy === 0 && pointInGeometry([c.lng, c.lat], f.geometry);
    cands.push({ ine: f.props.ine, n: ds.n || 0, d: inside ? -1 : dx * dx + dy * dy });
  }
  cands.sort((a, b) => a.d - b.d);
  const out = [];
  let total = 0;
  for (const m of cands) {
    if (out.length >= MAX_VISIBLE_MUNIS) break;
    if (out.length > 0 && total + m.n > MAX_VISIBLE_BUILDINGS) continue;
    out.push(m.ine);
    total += m.n;
  }
  return out;
}

function forEachBuilding(fn) {
  for (const st of activeMunis.values()) if (st.layer) st.layer.eachLayer(fn);
}

// ---------------------------------------------------------------------
// Iconos por tipo de edificio. Sólo desde zoom ICONS_MIN_ZOOM y sólo los
// edificios que caen en pantalla (Madrid tiene 124.000: pintarlos todos
// colgaría el navegador). Se recalculan al mover el mapa.
// ---------------------------------------------------------------------
const iconsLayer = L.layerGroup().addTo(map);

// Punto donde poner el icono: el centro de la caja del edificio si cae
// dentro de la planta; si no (edificios en L o en U), la media de sus
// vértices; y si tampoco, el primer vértice. Se calcula una vez.
function iconLatLng(lyr) {
  if (lyr._iconLatLng) return lyr._iconLatLng;
  const geom = lyr.feature.geometry;
  const c = lyr.getBounds().getCenter();
  let ll = c;
  if (!pointInGeometry([c.lng, c.lat], geom)) {
    const ring = geom.coordinates[0][0];
    let sx = 0, sy = 0;
    for (const [x, y] of ring) { sx += x; sy += y; }
    const avg = [sx / ring.length, sy / ring.length];
    ll = pointInGeometry(avg, geom) ? L.latLng(avg[1], avg[0]) : L.latLng(ring[0][1], ring[0][0]);
  }
  lyr._iconLatLng = ll;
  return ll;
}

function updateIcons() {
  iconsLayer.clearLayers();
  if (activeMunis.size === 0 || map.getZoom() < ICONS_MIN_ZOOM) return;
  const view = map.getBounds().pad(0.1);
  let n = 0;
  forEachBuilding((lyr) => {
    if (n >= ICONS_MAX || !view.intersects(lyr.getBounds())) return;
    const ll = iconLatLng(lyr);
    if (!view.contains(ll)) return;
    n++;
    L.marker(ll, { icon: iconForUse(lyr.feature.properties.use), keyboard: false })
      .on("click", () => lyr.openPopup(ll))
      .addTo(iconsLayer);
  });
}

function clearBuildings() {
  if (activeMunis.size === 0) return;
  for (const st of activeMunis.values()) if (st.layer) map.removeLayer(st.layer);
  activeMunis.clear();
  loadingNames.clear();
  showLoading();
  iconsLayer.clearLayers();
  if (choroplethLayer) choroplethLayer.resetStyle();
}

function buildingsLayerFor(data) {
  return L.geoJSON(data, {
    style: (feature) => ({
      fillColor: colorForYear(feature.properties.year),
      fillOpacity: 0.85,
      color: "#191919",
      weight: 0.4,
      opacity: 0.4,
    }),
    onEachFeature: (feature, lyr) => {
      const p = feature.properties;
      const iconUrl = USE_ICONS[p.use] || USE_ICONS["desconocido"];
      lyr.bindPopup(() => {
        const yearTxt = p.year ? p.year : t("nodata");
        const useTxt = USE_LABELS[p.use] || p.use || "—";
        const condTxt = COND_LABELS[p.cond] || p.cond || "—";
        return `<b>${t("popup.year", { y: yearTxt })}</b><br>` +
          `${t("popup.use")}: <img class="popup-icon" src="${iconUrl}" alt="" width="14" height="14"> ${useTxt}<br>` +
          `${t("popup.cond")}: ${condTxt}` +
          (p.dw ? `<br>${t("popup.dw")}: ${nf(p.dw)}` : "") +
          (p.ref ? `<br><span class="muted">${t("popup.ref")}: ${p.ref}</span>` : "");
      });
      lyr.on("mouseover", function () { this.setStyle({ weight: 2, opacity: 0.9 }); });
      lyr.on("mouseout", function () { this.setStyle({ weight: 0.4, opacity: 0.4 }); });
    },
  });
}

function drawMuni(ine, data) {
  const st = activeMunis.get(ine);
  if (!st || st.layer) return; // ya no se ve, o ya estaba pintado
  st.layer = buildingsLayerFor(data).addTo(map);
  updateIcons();
  openPendingBuilding(); // si se llegó aquí desde el buscador
}

function showLoading() {
  if (loadingNames.size === 0) {
    if (statusEl.dataset.kind === "loading") statusEl.style.display = "none";
    return;
  }
  const names = [...loadingNames.values()];
  statusEl.dataset.kind = "loading";
  statusEl.style.color = "";
  statusEl.style.display = "block";
  statusEl.textContent = t("status.loading", {
    names: names.slice(0, 3).join(", ") + (names.length > 3 ? t("status.andMore", { n: names.length - 3 }) : ""),
  });
}

// Edificios de un municipio. Formato compacto edificios/<INE>.json.gz
// (scripts/compactar_edificios.py): gzip + listas de enteros, ~12 veces más
// pequeño que el GeoJSON. Se descomprime aquí (salvo que el servidor ya lo
// mande descomprimido) y se reconstruye el GeoJSON en memoria. También
// acepta un .geojson normal.
async function fetchBuildings(url) {
  const r = await fetch(url, DATA_FETCH);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const buf = await r.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  const text = head[0] === 0x1f && head[1] === 0x8b
    ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).text()
    : new TextDecoder().decode(buf);
  const data = JSON.parse(text);
  return data.type === "FeatureCollection" ? data : decodeCompact(data);
}

const COORD_SCALE = 1e6; // coordenadas en millonésimas de grado
function decodeCompact(c) {
  let px = 0, py = 0;
  const features = c.f.map(([ref, year, cond, use, dw, polys]) => {
    const coordinates = polys.map((rings) => rings.map((flat) => {
      const ring = [];
      for (let i = 0; i < flat.length; i += 2) {
        px += flat[i];
        py += flat[i + 1];
        ring.push([px / COORD_SCALE, py / COORD_SCALE]);
      }
      ring.push(ring[0]);
      return ring;
    }));
    return {
      type: "Feature",
      properties: { ref, year: year || null, cond: c.cond[cond], use: c.use[use], dw },
      geometry: { type: "MultiPolygon", coordinates },
    };
  });
  return { type: "FeatureCollection", features };
}

function loadMuni(ine) {
  const dataset = BUILDING_DATASETS[ine];
  if (buildingsCache.has(ine)) {
    const data = buildingsCache.get(ine);
    buildingsCache.delete(ine); // re-insertar = marcar como usado hace poco
    buildingsCache.set(ine, data);
    drawMuni(ine, data);
    return;
  }
  loadingNames.set(ine, dataset.name);
  showLoading();
  fetchBuildings(dataset.file)
    .then((data) => {
      buildingsCache.set(ine, data);
      while (buildingsCache.size > BUILDINGS_CACHE_MAX) {
        buildingsCache.delete(buildingsCache.keys().next().value); // el más antiguo
      }
      loadingNames.delete(ine);
      showLoading();
      drawMuni(ine, data); // no hace nada si ya no está en pantalla
    })
    .catch((err) => {
      loadingNames.delete(ine);
      statusEl.dataset.kind = "error";
      statusEl.style.display = "block";
      statusEl.textContent = t("status.errMuni", { name: dataset.name }) + err.message;
      statusEl.style.color = ERROR_COLOR;
    });
}

function updateBuildings() {
  const detailZoom = map.getZoom() >= BUILDINGS_MIN_ZOOM;
  if (detailZoom !== wasDetailZoom) {
    wasDetailZoom = detailZoom;
    if (choroplethLayer) choroplethLayer.resetStyle(); // zonas compartidas
  }
  if (!detailZoom || muniFeatures.length === 0) {
    clearBuildings();
    updateIcons();
    return;
  }
  const wanted = new Set(municipiosVisibles());
  let changed = false;
  for (const [ine, st] of activeMunis) {
    if (wanted.has(ine)) continue;
    if (st.layer) map.removeLayer(st.layer);
    activeMunis.delete(ine);
    if (loadingNames.delete(ine)) showLoading();
    changed = true;
  }
  const toLoad = [...wanted].filter((ine) => !activeMunis.has(ine));
  for (const ine of toLoad) activeMunis.set(ine, { layer: null });
  if (changed || toLoad.length) {
    if (choroplethLayer) choroplethLayer.resetStyle(); // recalcula qué municipios se aclaran
  }
  for (const ine of toLoad) loadMuni(ine);
  updateIcons();
}

map.on("moveend", updateBuildings);

// ---------------------------------------------------------------------
// Buscador de direcciones.
// 1) Nominatim (OpenStreetMap): entiende bien texto libre ("gran via 28
//    madrid"). Sus normas piden como mucho 1 búsqueda por segundo y nada
//    de autocompletar mientras se escribe: por eso se busca al pulsar Enter.
// 2) Si no encuentra nada, CartoCiudad (IGN), el callejero oficial.
// Al elegir un resultado se vuela a ese punto (zoom 18), se cargan los
// edificios del municipio y se abre la ficha del edificio de ese portal.
// ---------------------------------------------------------------------
const searchForm = document.getElementById("search-form");
const searchInput = document.getElementById("search-input");
const searchBtn = document.getElementById("search-btn");
const searchResults = document.getElementById("search-results");
let lastSearchAt = 0;
let pendingPoint = null;  // { latlng, label } a la espera de que carguen los edificios
let searchMarker = null;

function showResults(items, msg) {
  searchResults.innerHTML = "";
  if (msg) {
    const li = document.createElement("li");
    li.className = "msg";
    li.textContent = msg;
    searchResults.appendChild(li);
  }
  for (const it of items) {
    const li = document.createElement("li");
    const main = document.createElement("span");
    main.textContent = it.main;
    li.appendChild(main);
    if (it.sub) {
      const sub = document.createElement("span");
      sub.className = "sub";
      sub.textContent = it.sub;
      li.appendChild(sub);
    }
    li.addEventListener("click", () => goTo(it));
    searchResults.appendChild(li);
  }
  searchResults.hidden = false;
}
function hideResults() { searchResults.hidden = true; }

async function searchNominatim(q) {
  const url = "https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=es&limit=6" +
    "&accept-language=" + LANG + "&q=" + encodeURIComponent(q);
  const r = await fetch(url);
  if (!r.ok) throw new Error("Nominatim HTTP " + r.status);
  return (await r.json()).map((x) => {
    const parts = x.display_name.split(", ");
    return { lat: +x.lat, lng: +x.lon, main: parts.slice(0, 2).join(", "), sub: parts.slice(2).join(", ") };
  });
}

async function searchCartoCiudad(q) {
  const url = "https://www.cartociudad.es/geocoder/api/geocoder/candidates?limit=6&q=" + encodeURIComponent(q);
  const r = await fetch(url);
  if (!r.ok) throw new Error("CartoCiudad HTTP " + r.status);
  return (await r.json())
    .filter((x) => x.lat != null && x.lng != null)
    .map((x) => ({ lat: x.lat, lng: x.lng, main: x.address, sub: [x.postalCode, x.province].filter(Boolean).join(" · ") }));
}

// Nominatim pide como mucho 1 búsqueda por segundo: esperar lo que haga falta.
async function nominatimThrottled(q) {
  const wait = 1100 - (Date.now() - lastSearchAt);
  if (wait > 0) await new Promise((res) => setTimeout(res, wait));
  lastSearchAt = Date.now();
  try { return await searchNominatim(q); } catch (e) { console.warn(e); return []; }
}
async function cartoCiudadSafe(q) {
  try { return await searchCartoCiudad(q); } catch (e) { console.warn(e); return []; }
}

// Versiones cada vez más cortas de una dirección que no se encuentra tal
// cual (nombres oficiales largos, códigos postales que no cuadran…):
//   "Gran Vía de Don Diego López de Haro 1, 48001 Bilbao"
//   -> "Gran Vía de Don Diego López de Haro 1, Bilbao"   (sin código postal)
//   -> "Gran Vía de Don Diego López 1, Bilbao" -> … -> "Gran Vía 1, Bilbao"
// (no se corta en "de", "del", "la"…, que no aportan nada al final).
const STOPWORDS = new Set(["de", "del", "la", "las", "el", "los", "y", "e", "a", "o", "da", "do", "das", "dos", "d", "l", "en"]);
function relaxedQueries(q) {
  const out = [];
  const add = (s) => { s = s.replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").replace(/^,\s*|,\s*$/g, "").trim(); if (s && s !== q && !out.includes(s)) out.push(s); };
  const noPostal = q.replace(/\b\d{5}\b/g, " ");
  add(noPostal);
  const parts = noPostal.split(",").map((s) => s.trim()).filter(Boolean);
  const streetPart = parts[0] || "";
  const rest = parts.slice(1).join(", ");
  const words = streetPart.split(/\s+/);
  let number = "";
  if (words.length > 1 && /^\d+[a-zA-Z]?$/.test(words[words.length - 1])) number = words.pop();
  for (let k = words.length - 1; k >= 2; k--) {
    if (STOPWORDS.has(words[k - 1].toLowerCase())) continue;
    add([words.slice(0, k).join(" ") + (number ? " " + number : ""), rest].filter(Boolean).join(", "));
  }
  return out.slice(0, 6); // tope de intentos (cada uno cuesta 1 s en Nominatim)
}

searchForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const q = searchInput.value.trim();
  if (q.length < 3) return;
  clearTimeout(suggestTimer);
  if (suggestAbort) suggestAbort.abort();
  searchBtn.disabled = true;
  showResults([], t("search.searching"));
  try {
    // 1) La dirección tal cual: si hay varias opciones, se muestran.
    let items = await nominatimThrottled(q);
    if (items.length === 0) items = await cartoCiudadSafe(q);
    if (items.length === 1) { hideResults(); goTo(items[0]); return; }
    if (items.length > 1) { showResults(items); return; }

    // 2) No se encontró tal cual: probar versiones más cortas y quedarse
    //    directamente con la primera opción que aparezca.
    for (const rq of relaxedQueries(q)) {
      showResults([], t("search.searchingQ", { q: rq }));
      items = await nominatimThrottled(rq);
      if (items.length === 0) items = await cartoCiudadSafe(rq);
      if (items.length > 0) {
        goTo(items[0]);
        // aviso en el desplegable del buscador (se cierra al hacer clic fuera)
        showResults([], t("search.closest", { q, m: items[0].main }));
        return;
      }
    }
    showResults([], t("search.none"));
  } catch (err) {
    showResults([], t("search.error") + err.message);
  } finally {
    searchBtn.disabled = false;
  }
});

document.addEventListener("click", (ev) => { if (!searchForm.contains(ev.target)) hideResults(); });

// ---------------------------------------------------------------------
// Sugerencias mientras se escribe (desde 3 letras, 300 ms después de la
// última tecla). Nominatim no lo permite, así que aquí se usan dos
// servicios pensados para autocompletar, consultados a la vez:
//  - Photon (komoot, datos de OpenStreetMap): entiende texto a medias
//    ("gran via mad").
//  - CartoCiudad (IGN): callejero oficial, con números de portal.
// Si el texto lleva un número, primero CartoCiudad (portales); si no, Photon.
// Al pulsar "Buscar" sin elegir sugerencia se usa la búsqueda de arriba.
// ---------------------------------------------------------------------
const SUGGEST_MIN = 3;
const SUGGEST_DELAY = 300;
const SUGGEST_EACH = 5; // tope por servicio
let suggestTimer = null;
let suggestAbort = null;

async function suggestPhoton(q, signal) {
  const url = "https://photon.komoot.io/api/?limit=" + SUGGEST_EACH +
    "&bbox=-18.4,27.5,4.6,44.0&q=" + encodeURIComponent(q);
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error("Photon HTTP " + r.status);
  return (await r.json()).features
    .filter((f) => f.properties.countrycode === "ES")
    .map((f) => {
      const p = f.properties;
      const street = p.street && p.housenumber ? `${p.street} ${p.housenumber}` : "";
      const main = street || p.name || p.street || "";
      const place = p.city || p.town || p.village || p.county || "";
      return {
        lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0],
        main: place && !main.includes(place) ? `${main}, ${place}` : main,
        sub: [p.postcode, p.state].filter(Boolean).join(" · "),
      };
    })
    .filter((it) => it.main);
}

// CartoCiudad devuelve calles y municipios sin coordenadas (lat 0): se
// piden con /find sólo si se elige esa sugerencia.
async function suggestCartoCiudad(q, signal) {
  const url = "https://www.cartociudad.es/geocoder/api/geocoder/candidates?limit=" + SUGGEST_EACH +
    "&q=" + encodeURIComponent(q);
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error("CartoCiudad HTTP " + r.status);
  return (await r.json()).map((x) => {
    const it = { lat: x.lat, lng: x.lng, main: x.address, sub: [x.postalCode, x.province].filter(Boolean).join(" · ") };
    if (!x.lat || !x.lng) {
      it.resolve = async () => {
        const f = await fetch(`https://www.cartociudad.es/geocoder/api/geocoder/find?id=${encodeURIComponent(x.id)}` +
          `&type=${encodeURIComponent(x.type)}` + (x.portalNumber ? `&portal=${x.portalNumber}` : ""));
        const d = f.ok ? await f.json() : null;
        if (!d || !d.lat || !d.lng) throw new Error("sin coordenadas");
        it.lat = d.lat; it.lng = d.lng;
      };
    }
    return it;
  });
}

function suggest(q) {
  if (suggestAbort) suggestAbort.abort();
  suggestAbort = new AbortController();
  const { signal } = suggestAbort;
  const safe = (p) => p.catch((e) => { if (e.name !== "AbortError") console.warn(e); return []; });
  Promise.all([safe(suggestPhoton(q, signal)), safe(suggestCartoCiudad(q, signal))]).then(([ph, cc]) => {
    if (signal.aborted || searchInput.value.trim() !== q) return;
    const seen = new Set();
    const items = (/\d/.test(q) ? [...cc, ...ph] : [...ph, ...cc]).filter((it) => {
      const k = it.main.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (items.length) showResults(items);
    else hideResults();
  });
}

searchInput.addEventListener("input", () => {
  clearTimeout(suggestTimer);
  const q = searchInput.value.trim();
  if (q.length < SUGGEST_MIN) {
    if (suggestAbort) suggestAbort.abort();
    hideResults();
    return;
  }
  suggestTimer = setTimeout(() => suggest(q), SUGGEST_DELAY);
});

// Teclado: flechas para moverse por las sugerencias, Enter para elegir, Esc para cerrar.
searchInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") { hideResults(); return; }
  const lis = [...searchResults.querySelectorAll("li:not(.msg)")];
  if (searchResults.hidden || lis.length === 0) return;
  const cur = lis.findIndex((li) => li.classList.contains("active"));
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault();
    const next = ev.key === "ArrowDown" ? (cur + 1) % lis.length : (cur <= 0 ? lis.length : cur) - 1;
    lis.forEach((li, i) => li.classList.toggle("active", i === next));
    lis[next].scrollIntoView({ block: "nearest" });
  } else if (ev.key === "Enter" && cur >= 0) {
    ev.preventDefault(); // elegir la sugerencia en vez de lanzar la búsqueda
    lis[cur].click();
  }
});

async function goTo(it) {
  hideResults();
  clearTimeout(suggestTimer);
  if (suggestAbort) suggestAbort.abort();
  if (it.resolve) {
    try { await it.resolve(); } catch (e) {
      showResults([], t("search.cantLocate", { m: it.main }));
      return;
    }
  }
  const latlng = L.latLng(it.lat, it.lng);
  if (searchMarker) map.removeLayer(searchMarker);
  searchMarker = L.circleMarker(latlng, {
    radius: 7, color: "#ffffff", weight: 2.5, fillColor: ERROR_COLOR, fillOpacity: 1,
  }).addTo(map).bindTooltip(it.main, { direction: "top", offset: [0, -8] });
  pendingPoint = { latlng, label: it.main };
  map.once("moveend", () => {
    // Si el municipio ya estaba cargado, drawMuni no se vuelve a
    // llamar: abrir la ficha desde aquí. Si se está descargando, lo hará
    // drawMuni al terminar.
    const muni = municipioEnPunto(latlng);
    if (muni && BUILDING_DATASETS[muni.ine]) openPendingBuilding();
    else {
      searchMarker.bindPopup(`<b>${escapeHtml(it.main)}</b><br><span class="muted">${t("search.noMuniData")}</span>`).openPopup();
      pendingPoint = null;
    }
  });
  map.flyTo(latlng, 18, { duration: 1.2 });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Abre la ficha del edificio que contiene el punto buscado. El punto del
// geocodificador suele caer en la acera, así que si no cae dentro de
// ninguno se usa el edificio más cercano a menos de 30 m.
function openPendingBuilding() {
  if (!pendingPoint) return;
  const { latlng } = pendingPoint;
  // Esperar a que estén pintados los edificios del municipio del punto
  // (drawMuni vuelve a llamar aquí al terminar de cargarlo).
  const muni = municipioEnPunto(latlng);
  const st = muni && activeMunis.get(muni.ine);
  if (st && !st.layer) return;
  pendingPoint = null;
  const pt = [latlng.lng, latlng.lat];
  let hit = null, best = null, bestD = 30;
  forEachBuilding((lyr) => {
    if (hit) return;
    const b = lyr.getBounds();
    if (b.contains(latlng) && pointInGeometry(pt, lyr.feature.geometry)) { hit = lyr; return; }
    const d = map.distance(latlng, b.getCenter());
    if (d < bestD + 40) { // descarte rápido por distancia al centro
      const dd = distanceToLayer(latlng, lyr);
      if (dd < bestD) { bestD = dd; best = lyr; }
    }
  });
  const target = hit || best;
  if (target) target.openPopup(latlng);
  else searchMarker.bindPopup(`<b>${escapeHtml(pendingLabel())}</b><br><span class="muted">${t("search.noBuilding")}</span>`).openPopup();
}
function pendingLabel() { return searchMarker && searchMarker.getTooltip() ? searchMarker.getTooltip().getContent() : t("search.address"); }

// Distancia (m) del punto al vértice más cercano del edificio.
function distanceToLayer(latlng, lyr) {
  let d = Infinity;
  for (const poly of lyr.feature.geometry.coordinates) {
    for (const [x, y] of poly[0]) {
      const dd = map.distance(latlng, [y, x]);
      if (dd < d) d = dd;
    }
  }
  return d;
}
