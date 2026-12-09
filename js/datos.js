// ---------------------------------------------------------------------
// Apartado "Datos": descarga edificio a edificio de un municipio, en CSV
// o GeoJSON. El fichero se genera aquí, en el navegador, a partir del
// mismo edificios/<INE>.json.gz que usa el mapa (no ocupa nada más en el
// servidor). Reutiliza loadIndex, fetchBuildings y buildingsCache de app.js.
// Las tablas de estadísticas (datos/*.csv) las genera scripts/build_datos.py.
// ---------------------------------------------------------------------
(function () {
  const input = document.getElementById("dl-muni");
  const list = document.getElementById("dl-munis");
  const statusEl = document.getElementById("dl-status");
  const buttons = document.querySelectorAll("[data-dl-format]");

  // Mismos nombres que las columnas de datos/municipios.csv
  const USE_CODES = {
    "1_residential": "residential", "2_agriculture": "agriculture", "3_industrial": "industrial",
    "4_1_office": "office", "4_2_retail": "retail", "4_3_publicServices": "public_services",
    "5_ancillary": "ancillary", "desconocido": "unknown",
  };
  const COND_CODES = { functional: "functional", declined: "declined", ruin: "ruin", demolished: "demolished" };
  const ATTRIBUTION =
    "Edificios: © Dirección General del Catastro (CC BY 4.0) · ©Bizkaiko Foru Aldundia · " +
    "© Gipuzkoako Foru Aldundia (CC BY-SA 4.0) · © Arabako Foru Aldundia / Diputación Foral de Álava (CC BY 4.0) · " +
    "Información geográfica propiedad del Gobierno de Navarra (CC BY 4.0). " +
    "Transformado por «¿Cuándo se construyó España?»";

  let byLabel = new Map(); // texto de la lista -> INE
  let index = {};

  const labelOf = (ine, d) => `${d.name} (${ine})`;

  loadIndex.then((idx) => {
    index = idx;
    const entries = Object.entries(idx).sort((a, b) => a[1].name.localeCompare(b[1].name, "es"));
    byLabel = new Map(entries.map(([ine, d]) => [labelOf(ine, d), ine]));
    list.innerHTML = "";
    const frag = document.createDocumentFragment();
    for (const label of byLabel.keys()) {
      const o = document.createElement("option");
      o.value = label;
      frag.appendChild(o);
    }
    list.appendChild(frag);
  });

  // Acepta el texto de la lista, un código INE o un nombre exacto.
  function pickedIne() {
    const v = input.value.trim();
    if (byLabel.has(v)) return byLabel.get(v);
    const code = (v.match(/\b(\d{5})\b/) || [])[1];
    if (code && index[code]) return code;
    const low = v.toLocaleLowerCase("es");
    const hits = Object.keys(index).filter((k) => index[k].name.toLocaleLowerCase("es") === low);
    return hits.length === 1 ? hits[0] : null;
  }

  // Centro de un edificio: centroide (por área) de sus anillos exteriores.
  function center(geom) {
    let a = 0, cx = 0, cy = 0;
    for (const poly of geom.coordinates) {
      const r = poly[0];
      for (let i = 0; i < r.length - 1; i++) {
        const [x0, y0] = r[i], [x1, y1] = r[i + 1];
        const f = x0 * y1 - x1 * y0;
        a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
      }
    }
    if (Math.abs(a) < 1e-14) return geom.coordinates[0][0][0];
    return [cx / (3 * a), cy / (3 * a)];
  }
  const r6 = (x) => Math.round(x * 1e6) / 1e6;

  function props(p) {
    return {
      ref: p.ref || "",
      year: p.year || null,
      use: USE_CODES[p.use] || "unknown",
      condition: COND_CODES[p.cond] || "",
      dwellings: p.dw || 0,
    };
  }

  function toCsv(data) {
    const parts = ["﻿ref,year,use,condition,dwellings,lat,lon\n"];
    for (const f of data.features) {
      const q = props(f.properties);
      const [lon, lat] = center(f.geometry);
      parts.push(`${q.ref},${q.year ?? ""},${q.use},${q.condition},${q.dwellings},${r6(lat)},${r6(lon)}\n`);
    }
    return new Blob(parts, { type: "text/csv;charset=utf-8" });
  }

  function toGeoJson(data, ine) {
    // Por trozos: el de Madrid pasa de 100 MB y un único JSON.stringify
    // podría agotar la memoria.
    const parts = [JSON.stringify({
      type: "FeatureCollection",
      name: `${index[ine].name} (${ine})`,
      attribution: ATTRIBUTION,
    }).slice(0, -1) + ',"features":[\n'];
    data.features.forEach((f, i) => {
      parts.push((i ? ",\n" : "") + JSON.stringify({ type: "Feature", properties: props(f.properties), geometry: f.geometry }));
    });
    parts.push("\n]}\n");
    return new Blob(parts, { type: "application/geo+json" });
  }

  function slug(s) {
    return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
  }

  function save(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function setStatus(text, isError) {
    statusEl.textContent = text;
    statusEl.classList.toggle("is-error", !!isError);
  }

  async function download(format) {
    const ine = pickedIne();
    if (!ine) { setStatus(t("data.bld.pick"), true); input.focus(); return; }
    const d = index[ine];
    buttons.forEach((b) => { b.disabled = true; });
    setStatus(t("data.bld.preparing", { name: d.name }));
    try {
      let data = buildingsCache.get(ine);
      if (!data) data = await fetchBuildings(d.file);
      const blob = format === "csv" ? toCsv(data) : toGeoJson(data, ine);
      save(blob, `edificios_${ine}_${slug(d.name)}.${format === "csv" ? "csv" : "geojson"}`);
      setStatus(t("data.bld.done", { name: d.name, n: nf(data.features.length) }));
    } catch (err) {
      setStatus(t("data.bld.error", { name: d.name }) + " " + err.message, true);
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
    }
  }

  buttons.forEach((b) => b.addEventListener("click", () => download(b.dataset.dlFormat)));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); download("csv"); } });
  document.addEventListener("langchange", () => setStatus(""));
})();
