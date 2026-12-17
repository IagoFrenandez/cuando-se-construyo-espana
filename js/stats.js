// ---------------------------------------------------------------------
// Apartado "Estadísticas". Todo se calcula en el navegador a partir del
// índice de municipios que usa el mapa (web/municipios.json): por cada
// municipio, nº de edificios, recuento por décadas y año medio. Y de
// web/usos.json (scripts/build_web.py): edificios por uso, con su año
// medio y su reparto por décadas, y nº de viviendas.
// Se carga después de app.js y reutiliza su loadIndex, loadUsos(),
// verEnMapa(), USE_LABELS y USE_ICONS.
// ---------------------------------------------------------------------
(function () {
  // Provincia (2 primeras cifras del código INE) -> [nombre, comunidad]
  const PROV = {
    "01": ["Araba/Álava", "País Vasco"], "02": ["Albacete", "Castilla-La Mancha"],
    "03": ["Alicante/Alacant", "Comunitat Valenciana"], "04": ["Almería", "Andalucía"],
    "05": ["Ávila", "Castilla y León"], "06": ["Badajoz", "Extremadura"],
    "07": ["Illes Balears", "Illes Balears"], "08": ["Barcelona", "Cataluña"],
    "09": ["Burgos", "Castilla y León"], "10": ["Cáceres", "Extremadura"],
    "11": ["Cádiz", "Andalucía"], "12": ["Castellón/Castelló", "Comunitat Valenciana"],
    "13": ["Ciudad Real", "Castilla-La Mancha"], "14": ["Córdoba", "Andalucía"],
    "15": ["A Coruña", "Galicia"], "16": ["Cuenca", "Castilla-La Mancha"],
    "17": ["Girona", "Cataluña"], "18": ["Granada", "Andalucía"],
    "19": ["Guadalajara", "Castilla-La Mancha"], "20": ["Gipuzkoa", "País Vasco"],
    "21": ["Huelva", "Andalucía"], "22": ["Huesca", "Aragón"],
    "23": ["Jaén", "Andalucía"], "24": ["León", "Castilla y León"],
    "25": ["Lleida", "Cataluña"], "26": ["La Rioja", "La Rioja"],
    "27": ["Lugo", "Galicia"], "28": ["Madrid", "Comunidad de Madrid"],
    "29": ["Málaga", "Andalucía"], "30": ["Murcia", "Región de Murcia"],
    "31": ["Navarra", "Navarra"], "32": ["Ourense", "Galicia"],
    "33": ["Asturias", "Asturias"], "34": ["Palencia", "Castilla y León"],
    "35": ["Las Palmas", "Canarias"], "36": ["Pontevedra", "Galicia"],
    "37": ["Salamanca", "Castilla y León"], "38": ["Santa Cruz de Tenerife", "Canarias"],
    "39": ["Cantabria", "Cantabria"], "40": ["Segovia", "Castilla y León"],
    "41": ["Sevilla", "Andalucía"], "42": ["Soria", "Castilla y León"],
    "43": ["Tarragona", "Cataluña"], "44": ["Teruel", "Aragón"],
    "45": ["Toledo", "Castilla-La Mancha"], "46": ["Valencia/València", "Comunitat Valenciana"],
    "47": ["Valladolid", "Castilla y León"], "48": ["Bizkaia", "País Vasco"],
    "49": ["Zamora", "Castilla y León"], "50": ["Zaragoza", "Aragón"],
    "51": ["Ceuta", "Ceuta"], "52": ["Melilla", "Melilla"],
    // Territorio mancomunado (no pertenece a ningún municipio)
    "53": ["Cantabria (mancomunado)", "Cantabria"],
  };

  // Décadas del índice. Rampa marrón ordinal: más claro = más antiguo,
  // como en el mapa.
  const BANDS = [
    ["A1950", null, "<1950", "#ddc49c"],
    ["A1950_1959", "1950–1959", "50s", "#d0b285"],
    ["A1960_1969", "1960–1969", "60s", "#c19f6f"],
    ["A1970_1979", "1970–1979", "70s", "#ae875a"],
    ["A1980_1989", "1980–1989", "80s", "#987046"],
    ["A1990_1999", "1990–1999", "90s", "#7f5936"],
    ["A2000_2009", "2000–2009", "2000s", "#664429"],
    ["A2010", null, "2010+", "#4f301a"],
  ];
  // Texto de la banda en el idioma actual (bandLabel viene de app.js).
  const bl = (b) => bandLabel(b[0]);
  const MIN_EDIFICIOS_RANKING = 500; // para que un pueblo de 12 casas no domine el ranking

  const fmt = (n) => nf(Math.round(n));
  const pct = (x, d = 1) => nf(x * 100, { minimumFractionDigits: d, maximumFractionDigits: d }) + (LANG === "en" ? "%" : " %");
  function compact(n) {
    if (n >= 1e6) return nf(n / 1e6, { maximumFractionDigits: 1 }) + t("num.million");
    if (n >= 1e4) return nf(Math.round(n / 1e3)) + t("num.thousand");
    return fmt(n);
  }
  const where = () => scope || t("spain");
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // --- Tooltip compartido por todos los gráficos ----------------------
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  document.body.appendChild(tip);
  function showTip(ev, html) {
    tip.innerHTML = html;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let x = ev.clientX + 14, y = ev.clientY + 14;
    if (x + r.width > window.innerWidth - 8) x = ev.clientX - r.width - 14;
    if (y + r.height > window.innerHeight - 8) y = ev.clientY - r.height - 14;
    tip.style.left = x + "px";
    tip.style.top = y + "px";
  }
  function hideTip() { tip.hidden = true; }
  function bindTip(el, html) {
    el.addEventListener("mousemove", (ev) => showTip(ev, html));
    el.addEventListener("mouseleave", hideTip);
    el.addEventListener("focus", () => {
      const r = el.getBoundingClientRect();
      showTip({ clientX: r.right, clientY: r.top }, html);
    });
    el.addEventListener("blur", hideTip);
  }

  // --- Agregación -----------------------------------------------------
  function aggregate(munis) {
    const counts = Object.fromEntries(BANDS.map(([k]) => [k, 0]));
    let n = 0, total = 0, yearSum = 0;
    for (const m of munis) {
      n += m.n || 0;
      if (m.total && m.avg_year) { total += m.total; yearSum += m.avg_year * m.total; }
      if (m.counts) for (const [k] of BANDS) counts[k] += m.counts[k] || 0;
    }
    const known = BANDS.reduce((s, [k]) => s + counts[k], 0);
    return { munis: munis.length, n, total, known, counts, avg: total ? yearSum / total : null };
  }

  let ALL = [];          // [{ine, name, prov, ccaa, n, total, avg_year, counts}]
  let BY_CCAA = new Map();
  let scope = "";        // "" = España; si no, nombre de la comunidad
  let HAS_USOS = false;

  const scopeSel = document.getElementById("stats-scope");

  // Nº de expediente = total de edificios, en cuanto llega el índice
  // (se recalcula si cambian los datos).
  loadIndex.then((index) => {
    const total = Object.values(index).reduce((s, d) => s + (d.n || 0), 0);
    if (!total) return;
    const showTotal = () => document.querySelectorAll(".expte-n").forEach((el) => { el.textContent = nf(total); });
    showTotal();
    document.addEventListener("langchange", showTotal);
  });

  // El resto del apartado, y web/usos.json (el fichero más pesado), se
  // preparan al acercarse a él, no al abrir la página.
  function whenNear(el) {
    return new Promise((resolve) => {
      if (!("IntersectionObserver" in window)) { resolve(); return; }
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { io.disconnect(); resolve(); }
      }, { rootMargin: "1200px 0px" });
      io.observe(el);
    });
  }

  // loadUsos viene de app.js; sin usos.json se oculta ese bloque.
  whenNear(document.getElementById("estadisticas")).then(() => Promise.all([loadIndex, loadUsos()])).then(([index, usos]) => {
    HAS_USOS = !!usos;
    document.getElementById("uses-block").hidden = !HAS_USOS;
    ALL = Object.entries(index).map(([ine, d]) => {
      const p = PROV[ine.slice(0, 2)] || ["—", "—"];
      const u = usos && usos[ine];
      return { ine, name: d.name, prov: p[0], ccaa: p[1], n: d.n || 0, total: d.total || 0, avg_year: d.avg_year || null, counts: d.counts,
        uses: u ? u.u : null, dw: u ? u.dw : 0 };
    });
    if (ALL.length === 0) {
      document.getElementById("stats-body").innerHTML = `<p class="muted">${t("stats.noIndex")}</p>`;
      return;
    }
    for (const m of ALL) {
      if (!BY_CCAA.has(m.ccaa)) BY_CCAA.set(m.ccaa, []);
      BY_CCAA.get(m.ccaa).push(m);
    }
    const names = [...BY_CCAA.keys()].sort((a, b) => a.localeCompare(b, "es"));
    const fillScope = () => {
      scopeSel.innerHTML = `<option value="">${esc(t("stats.all"))}</option>` +
        names.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
      scopeSel.value = scope;
    };
    fillScope();
    scopeSel.addEventListener("change", () => setScope(scopeSel.value));
    setScope("");
    // Cambio de idioma: volver a pintar todo el apartado.
    document.addEventListener("langchange", () => { hideTip(); fillScope(); setScope(scope); });
  });

  function setScope(s) {
    scope = s;
    scopeSel.value = s;
    const munis = s ? BY_CCAA.get(s) : ALL;
    const agg = aggregate(munis);
    const uagg = HAS_USOS ? aggregateUses(munis) : null;
    renderKpis(agg, uagg);
    renderDecades(agg);
    renderCcaa();
    if (uagg) renderUses(uagg);
    renderRankings(munis);
  }

  // --- Cifras clave ---------------------------------------------------
  function renderKpis(a, u) {
    const old = a.known ? a.counts.A1950 / a.known : 0;
    const recent = a.known ? (a.counts.A2000_2009 + a.counts.A2010) / a.known : 0;
    const peak = BANDS.reduce((best, b) => (a.counts[b[0]] > a.counts[best[0]] ? b : best), BANDS[0]);
    document.getElementById("stats-kpis").innerHTML = `
      <div class="kpi kpi-hero">
        <div class="kpi-label">${esc(t("kpi.avg", { w: where() }))}</div>
        <div class="kpi-value">${a.avg ? Math.round(a.avg) : "—"}</div>
        <div class="kpi-sub">${t("kpi.avgSub", { n: fmt(a.total) })}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${t("kpi.n")}</div>
        <div class="kpi-value">${compact(a.n)}</div>
        <div class="kpi-sub">${t("kpi.nSub", { n: fmt(a.munis) })}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${t("kpi.old")}</div>
        <div class="kpi-value">${pct(old, 0)}</div>
        <div class="kpi-sub">${t("kpi.buildings", { n: compact(a.counts.A1950) })}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${t("kpi.recent")}</div>
        <div class="kpi-value">${pct(recent, 0)}</div>
        <div class="kpi-sub">${t("kpi.buildings", { n: compact(a.counts.A2000_2009 + a.counts.A2010) })}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">${t("kpi.peak")}</div>
        <div class="kpi-value">${peak[0] === "A1950" ? "&lt;1950" : esc(bl(peak))}</div>
        <div class="kpi-sub">${t("kpi.ofTotal", { p: pct(a.known ? a.counts[peak[0]] / a.known : 0) })}</div>
      </div>` + (u ? `
      <div class="kpi">
        <div class="kpi-label">${t("kpi.dw")}</div>
        <div class="kpi-value">${compact(u.dw)}</div>
        <div class="kpi-sub">${t("kpi.dwSub", { p: pct(u.total ? (u.byUse["1_residential"] ? u.byUse["1_residential"].n : 0) / u.total : 0, 0) })}</div>
      </div>` : "");
    document.getElementById("stats-kpis").classList.toggle("kpis-6", !!u);
  }

  // --- Columnas: edificios por década ----------------------------------
  function niceMax(v) {
    const steps = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1];
    return steps.find((s) => s >= v) || 1;
  }
  function renderDecades(a) {
    const shares = BANDS.map(([k]) => (a.known ? a.counts[k] / a.known : 0));
    const top = niceMax(Math.max(...shares));
    const tickStep = top <= 0.2 ? 0.05 : top <= 0.4 ? 0.1 : 0.2;
    const ticks = [];
    for (let t = 0; t <= top + 1e-9; t += tickStep) ticks.push(t);
    const maxI = shares.indexOf(Math.max(...shares));
    document.getElementById("decades-title").textContent =
      `${t("dec.titleBase")} · ${where()}`;

    const chart = document.getElementById("decades-chart");
    chart.innerHTML = `
      <div class="cols-plot">
        ${ticks.map((t) => `<div class="grid-line" style="bottom:${(t / top) * 100}%"><span>${pct(t, 0)}</span></div>`).join("")}
        <div class="cols-bars">
          ${BANDS.map((b, i) => `
            <div class="col" tabindex="0" data-i="${i}" aria-label="${esc(bl(b))}: ${pct(shares[i])}">
              ${i === maxI ? `<span class="col-cap" style="bottom:${(shares[i] / top) * 100}%">${pct(shares[i], 0)}</span>` : ""}
              <div class="col-bar" style="height:${(shares[i] / top) * 100}%;background:${b[3]}"></div>
            </div>`).join("")}
        </div>
      </div>
      <div class="cols-labels">${BANDS.map((b) => `<span>${b[2]}</span>`).join("")}</div>`;
    chart.querySelectorAll(".col").forEach((el) => {
      const i = +el.dataset.i;
      bindTip(el, `<b>${bl(BANDS[i])}</b><br>${t("kpi.buildings", { n: fmt(a.counts[BANDS[i][0]]) })}<br><span class="muted">${t("dec.tipShare", { p: pct(shares[i]) })}</span>`);
    });

    document.getElementById("decades-table").innerHTML =
      `<thead><tr><th>${t("tbl.decade")}</th><th>${t("tbl.buildings")}</th><th>%</th></tr></thead><tbody>` +
      BANDS.map((b, i) => `<tr><td>${bl(b)}</td><td>${fmt(a.counts[b[0]])}</td><td>${pct(shares[i])}</td></tr>`).join("") +
      `<tr class="muted"><td>${t("tbl.noYear")}</td><td>${fmt(a.n - a.known)}</td><td>—</td></tr></tbody>`;
  }

  // --- Puntos: año medio por comunidad ---------------------------------
  function renderCcaa() {
    const rows = [...BY_CCAA.entries()].map(([c, ms]) => ({ c, ...aggregate(ms) }))
      .filter((r) => r.avg)
      .sort((x, y) => x.avg - y.avg);
    const lo = Math.floor(Math.min(...rows.map((r) => r.avg)) / 10) * 10;
    const hi = Math.ceil(Math.max(...rows.map((r) => r.avg)) / 10) * 10;
    const xpos = (v) => ((v - lo) / (hi - lo)) * 100;
    const ticks = [];
    for (let t = lo; t <= hi; t += hi - lo > 40 ? 10 : 5) ticks.push(t);
    const chart = document.getElementById("ccaa-chart");
    chart.innerHTML = `
      <div class="dots">
        ${rows.map((r) => `
          <button type="button" class="dot-row${r.c === scope ? " sel" : ""}" data-c="${esc(r.c)}">
            <span class="dot-name">${esc(r.c)}</span>
            <span class="dot-track">
              ${ticks.map((t) => `<i class="vline" style="left:${xpos(t)}%"></i>`).join("")}
              <span class="dot" style="left:${xpos(r.avg)}%"></span>
            </span>
            <span class="dot-val">${Math.round(r.avg)}</span>
          </button>`).join("")}
        <div class="dot-row dot-axis" aria-hidden="true">
          <span class="dot-name"></span>
          <span class="dot-track">${ticks.map((t) => `<span class="tick" style="left:${xpos(t)}%">${t}</span>`).join("")}</span>
          <span class="dot-val"></span>
        </div>
      </div>`;
    chart.querySelectorAll("button.dot-row").forEach((el) => {
      const r = rows.find((x) => x.c === el.dataset.c);
      bindTip(el, `<b>${esc(r.c)}</b><br>${t("tip.avg", { y: nf(r.avg, { maximumFractionDigits: 1 }) })}<br>` +
        `${t("ccaa.tipN", { n: fmt(r.n), m: fmt(r.munis) })}<br>` +
        `<span class="muted">${t("ccaa.tipOld", { p: pct(r.known ? r.counts.A1950 / r.known : 0) })}</span><br>` +
        `<span class="muted">${t("ccaa.tipClick")}</span>`);
      el.addEventListener("click", () => { hideTip(); setScope(el.dataset.c === scope ? "" : el.dataset.c); });
    });
  }

  // --- Usos del edificio ----------------------------------------------
  // Orden fijo de los usos (el de la leyenda del mapa).
  const USE_ORDER = Object.keys(USE_LABELS);
  const useLabel = (u) => USE_LABELS[u] || USE_LABELS.desconocido;
  const useIcon = (u) => USE_ICONS[u] || USE_ICONS.desconocido;

  function aggregateUses(munis) {
    const byUse = {};
    let total = 0, dw = 0;
    for (const m of munis) {
      dw += m.dw || 0;
      if (!m.uses) continue;
      for (const [raw, r] of Object.entries(m.uses)) {
        const u = USE_ORDER.includes(raw) ? raw : "desconocido";
        const acc = byUse[u] || (byUse[u] = { n: 0, ysum: 0, ycount: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0] });
        acc.n += r[0]; acc.ysum += r[1]; acc.ycount += r[2];
        for (let i = 0; i < 8; i++) acc.bands[i] += r[3 + i];
        total += r[0];
      }
    }
    return { byUse, total, dw };
  }

  function renderUses(u) {
    const rows = USE_ORDER.filter((k) => u.byUse[k] && u.byUse[k].n > 0)
      .map((k) => ({ k, ...u.byUse[k], share: u.total ? u.byUse[k].n / u.total : 0, avg: u.byUse[k].ycount ? u.byUse[k].ysum / u.byUse[k].ycount : null }));

    // 1) Barras: edificios por uso (de más a menos)
    document.getElementById("uses-title").textContent = `${t("uses.titleBase")} · ${where()}`;
    const byN = [...rows].sort((a, b) => b.n - a.n);
    const top = Math.max(...byN.map((r) => r.share), 0.0001);
    const bars = document.getElementById("uses-chart");
    bars.innerHTML = `<div class="hbars">${byN.map((r) => `
      <div class="hbar-row" tabindex="0" data-k="${r.k}">
        <span class="hbar-name"><img src="${useIcon(r.k)}" alt="" width="16" height="16">${esc(useLabel(r.k))}</span>
        <span class="hbar-track"><span class="hbar" style="width:${(r.share / top) * 100}%"></span><span class="hbar-val">${pct(r.share)}</span></span>
      </div>`).join("")}</div>`;
    bars.querySelectorAll(".hbar-row").forEach((el) => {
      const r = rows.find((x) => x.k === el.dataset.k);
      bindTip(el, `<b>${esc(useLabel(r.k))}</b><br>${t("uses.tipN", { n: fmt(r.n), p: pct(r.share) })}<br>` +
        `<span class="muted">${t("tip.avg", { y: r.avg ? Math.round(r.avg) : "—" })}</span>`);
    });
    document.getElementById("uses-table").innerHTML =
      `<thead><tr><th>${t("tbl.use")}</th><th>${t("tbl.buildings")}</th><th>%</th><th>${t("tbl.avg")}</th></tr></thead><tbody>` +
      byN.map((r) => `<tr><td>${esc(useLabel(r.k))}</td><td>${fmt(r.n)}</td><td>${pct(r.share)}</td><td>${r.avg ? Math.round(r.avg) : "—"}</td></tr>`).join("") +
      `</tbody>`;

    // 2) Puntos: año medio por uso (del más antiguo al más nuevo)
    const dated = rows.filter((r) => r.avg).sort((a, b) => a.avg - b.avg);
    const lo = Math.floor(Math.min(...dated.map((r) => r.avg)) / 10) * 10;
    const hi = Math.ceil(Math.max(...dated.map((r) => r.avg)) / 10) * 10 || lo + 10;
    const xpos = (v) => ((v - lo) / Math.max(hi - lo, 1)) * 100;
    const ticks = [];
    for (let t = lo; t <= hi; t += hi - lo > 40 ? 10 : 5) ticks.push(t);
    const dots = document.getElementById("uses-year-chart");
    dots.innerHTML = `<div class="dots">${dated.map((r) => `
        <div class="dot-row static" tabindex="0" data-k="${r.k}">
          <span class="dot-name"><img class="dot-icon" src="${useIcon(r.k)}" alt="" width="14" height="14">${esc(useLabel(r.k))}</span>
          <span class="dot-track">
            ${ticks.map((t) => `<i class="vline" style="left:${xpos(t)}%"></i>`).join("")}
            <span class="dot" style="left:${xpos(r.avg)}%"></span>
          </span>
          <span class="dot-val">${Math.round(r.avg)}</span>
        </div>`).join("")}
        <div class="dot-row dot-axis" aria-hidden="true">
          <span class="dot-name"></span>
          <span class="dot-track">${ticks.map((t) => `<span class="tick" style="left:${xpos(t)}%">${t}</span>`).join("")}</span>
          <span class="dot-val"></span>
        </div></div>`;
    dots.querySelectorAll(".dot-row.static").forEach((el) => {
      const r = rows.find((x) => x.k === el.dataset.k);
      bindTip(el, `<b>${esc(useLabel(r.k))}</b><br>${t("tip.avg", { y: nf(r.avg, { maximumFractionDigits: 1 }) })}<br>` +
        `<span class="muted">${t("uses.tipYear", { n: fmt(r.ycount) })}</span>`);
    });

    // 3) Mapa de calor: de cada uso, qué % se construyó en cada década
    //    (cada fila suma 100 %). Escala marrón secuencial, 0 % = casi blanco.
    document.getElementById("uses-heat-title").textContent = `${t("heat.titleBase")} · ${where()}`;
    const heatRows = byN.filter((r) => r.ycount > 0);
    const RAMP = ["#f6eedf", "#e6cfa6", "#d6b585", "#c49b66", "#ad7f4b", "#926337", "#744a27", "#53331a"];
    const cellColor = (s, max) => RAMP[Math.min(RAMP.length - 1, Math.round((s / max) * (RAMP.length - 1)))];
    // Una sola escala para toda la tabla: el mismo % tiene el mismo color en todas las filas.
    const max = Math.max(0.0001, ...heatRows.flatMap((r) => r.bands.map((b) => b / r.ycount)));
    const heat = document.getElementById("uses-heat");
    heat.innerHTML = `<table class="heat">
      <thead><tr><th></th>${BANDS.map((b) => `<th>${b[2]}</th>`).join("")}</tr></thead>
      <tbody>${heatRows.map((r) => {
        const shares = r.bands.map((b) => b / r.ycount);
        return `<tr><th><img src="${useIcon(r.k)}" alt="" width="14" height="14">${esc(useLabel(r.k))}</th>${shares.map((s, i) => {
          const c = cellColor(s, max);
          const dark = RAMP.indexOf(c) >= 5;
          return `<td tabindex="0" style="background:${c};color:${dark ? "#ffffff" : "#191919"}" data-k="${r.k}" data-i="${i}">${Math.round(s * 100)}</td>`;
        }).join("")}</tr>`;
      }).join("")}</tbody></table>`;
    heat.querySelectorAll("td").forEach((el) => {
      const r = rows.find((x) => x.k === el.dataset.k);
      const i = +el.dataset.i;
      bindTip(el, `<b>${esc(useLabel(r.k))} · ${bl(BANDS[i])}</b><br>${t("kpi.buildings", { n: fmt(r.bands[i]) })}<br>` +
        `<span class="muted">${t("heat.tip", { p: pct(r.bands[i] / r.ycount) })}</span>`);
    });
  }

  // --- Rankings de municipios -----------------------------------------
  function rankList(id, list, valueFn) {
    const el = document.getElementById(id);
    el.innerHTML = list.map((m, i) => `
      <li>
        <span class="rk-pos">${i + 1}</span>
        <span class="rk-name">${esc(m.name)}<span class="rk-prov">${esc(m.prov)}</span></span>
        <span class="rk-val">${valueFn(m)}</span>
        <button type="button" class="rk-go" data-ine="${m.ine}" title="${esc(t("rank.goAria", { m: m.name }))}" aria-label="${esc(t("rank.goAria", { m: m.name }))}">${t("rank.go")}</button>
      </li>`).join("");
    el.querySelectorAll(".rk-go").forEach((b) => b.addEventListener("click", () => verEnMapa(b.dataset.ine)));
  }
  function renderRankings(munis) {
    const elig = munis.filter((m) => m.avg_year && m.total >= MIN_EDIFICIOS_RANKING);
    const byYear = [...elig].sort((a, b) => a.avg_year - b.avg_year);
    rankList("rank-old", byYear.slice(0, 10), (m) => Math.round(m.avg_year));
    rankList("rank-new", byYear.slice(-10).reverse(), (m) => Math.round(m.avg_year));
    rankList("rank-big", [...munis].sort((a, b) => b.n - a.n).slice(0, 10), (m) => compact(m.n));
    document.getElementById("rank-note").textContent =
      t("rank.note", { w: where(), min: fmt(MIN_EDIFICIOS_RANKING), n: fmt(elig.length) });
  }
})();
