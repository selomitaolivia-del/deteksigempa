/* =====================================================================
   EARTHQUAKE ANALYTICS - main.js
   Alur:
     1. init()          -> ambil /api/meta, bangun filter sidebar
     2. loadAnalysis()  -> ambil /api/analysis sesuai filter
     3. renderOverview  -> isi kartu metrik, ringkasan, insight
     4. renderTab()     -> gambar grafik untuk tab yang sedang dibuka
   ===================================================================== */
(() => {
  'use strict';

  // ------------------------------------------------------------------
  // 1. KONSTANTA, STATE, DAN FUNGSI BANTU
  // ------------------------------------------------------------------
  const GRID = 'rgba(255,255,255,0.07)';
  const PLOT_CONFIG = {
    responsive: true,
    displaylogo: false,
    modeBarButtonsToRemove: ['lasso2d', 'select2d'],
  };

  const state = {
    meta: null,            // info filter dari server
    data: null,            // hasil analisis terakhir
    selected: new Set(),   // cluster yang dipilih
    tab: 'peta',           // tab aktif
    dirty: new Set(),      // tab yang perlu digambar ulang
    table: { page: 1, sort: 'mag', order: 'desc', q: '', token: 0 },
    controller: null,      // untuk membatalkan request lama
    timer: null,           // debounce filter
  };
  const ui = {};           // referensi komponen slider

  const el = (id) => document.getElementById(id);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  /** Mencegah teks dari data disisipkan sebagai HTML (aman dari XSS). */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  /** Mengubah **tebal** pada teks dari server menjadi <strong>. */
  const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

  /** Format angka gaya Indonesia: 1234.5 -> "1.234,5" */
  const num = (n, d = 0) => (n == null ? '-' : Number(n).toLocaleString('id-ID', {
    minimumFractionDigits: d, maximumFractionDigits: d,
  }));

  async function getJSON(url, signal) {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error('Server mengembalikan status ' + res.status);
    return res.json();
  }

  // ------------------------------------------------------------------
  // 2. STATUS: LOADING, ERROR, DATA KOSONG
  // ------------------------------------------------------------------
  const setLoading = (on) => el('loadbar').classList.toggle('active', on);

  function showError(msg) {
    const box = el('errorBox');
    box.textContent = 'Terjadi kesalahan: ' + msg;
    box.hidden = false;
  }
  const hideError = () => { el('errorBox').hidden = true; };

  function toggleContent(hasData) {
    el('content').hidden = !hasData;
    el('emptyBox').hidden = hasData;
  }

  // ------------------------------------------------------------------
  // 3. SLIDER GANDA (min - max)
  // ------------------------------------------------------------------
  function initDual(root, { min, max, step, onInput }) {
    const a = root.querySelector('.dual-min');
    const b = root.querySelector('.dual-max');
    const fill = root.querySelector('.dual-fill');

    [a, b].forEach((i) => { i.min = min; i.max = max; i.step = step; });
    a.value = min;
    b.value = max;

    function update(src, notify) {
      let lo = Number(a.value);
      let hi = Number(b.value);
      // Cegah dua "kepala" slider saling melewati
      if (lo > hi) {
        if (src === a) { lo = hi; a.value = lo; } else { hi = lo; b.value = hi; }
      }
      const span = max - min || 1;
      fill.style.left = ((lo - min) / span * 100) + '%';
      fill.style.right = (100 - (hi - min) / span * 100) + '%';
      onInput(lo, hi, notify);
    }

    a.addEventListener('input', () => update(a, true));
    b.addEventListener('input', () => update(b, true));
    update(null, false);

    return {
      get: () => [Number(a.value), Number(b.value)],
      reset() { a.value = min; b.value = max; update(null, false); },
    };
  }

  // ------------------------------------------------------------------
  // 4. FILTER SIDEBAR
  // ------------------------------------------------------------------
  function buildFilters() {
    const m = state.meta;

    ui.mag = initDual(el('dualMag'), {
      min: m.bounds.mag[0], max: m.bounds.mag[1], step: 0.1,
      onInput: (lo, hi, notify) => {
        el('magVal').textContent = `${num(lo, 1)} sampai ${num(hi, 1)}`;
        if (notify) scheduleLoad();
      },
    });

    ui.depth = initDual(el('dualDepth'), {
      min: m.bounds.depth[0], max: m.bounds.depth[1], step: 1,
      onInput: (lo, hi, notify) => {
        el('depthVal').textContent = `${num(lo)} sampai ${num(hi)} km`;
        if (notify) scheduleLoad();
      },
    });

    // Chip cluster
    state.selected = new Set(m.cluster_labels);
    const wrap = el('clusterChips');
    wrap.innerHTML = '';
    m.cluster_labels.forEach((label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cl-chip';
      b.dataset.label = label;
      b.style.setProperty('--c', m.color_map[label]);
      b.setAttribute('aria-pressed', 'true');
      b.innerHTML = `<span class="dot"></span>${esc(label)}`;
      b.addEventListener('click', () => {
        if (state.selected.has(label)) state.selected.delete(label);
        else state.selected.add(label);
        b.setAttribute('aria-pressed', state.selected.has(label));
        scheduleLoad();
      });
      wrap.appendChild(b);
    });

    const setAllChips = (on) => {
      state.selected = new Set(on ? m.cluster_labels : []);
      $$('.cl-chip').forEach((c) => c.setAttribute('aria-pressed', on));
      scheduleLoad();
    };
    el('btnAll').addEventListener('click', () => setAllChips(true));
    el('btnNone').addEventListener('click', () => setAllChips(false));

    // Tanggal (hanya jika data punya kolom waktu)
    if (m.has_time) {
      el('dateField').hidden = false;
      const [d0, d1] = m.date_range;
      [el('dateStart'), el('dateEnd')].forEach((i) => {
        i.min = d0; i.max = d1;
        i.addEventListener('change', scheduleLoad);
      });
      el('dateStart').value = d0;
      el('dateEnd').value = d1;
    }

    // Tombol reset
    el('btnReset').addEventListener('click', () => {
      ui.mag.reset();
      ui.depth.reset();
      setAllChips(true);
      if (m.has_time) {
        el('dateStart').value = m.date_range[0];
        el('dateEnd').value = m.date_range[1];
      }
      scheduleLoad();
    });
  }

  /** Mengubah kondisi filter menjadi query string untuk API. */
  function filterParams() {
    const p = new URLSearchParams();
    const [m1, m2] = ui.mag.get();
    const [d1, d2] = ui.depth.get();
    p.set('mag_min', m1);
    p.set('mag_max', m2);
    p.set('depth_min', d1);
    p.set('depth_max', d2);
    p.set('clusters', [...state.selected].join(','));
    if (state.meta.has_time) {
      p.set('date_start', el('dateStart').value);
      p.set('date_end', el('dateEnd').value);
    }
    return p;
  }

  /** Debounce: tunggu 250 ms setelah filter berhenti digeser. */
  function scheduleLoad() {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => { state.table.page = 1; loadAnalysis(); }, 250);
  }

  // ------------------------------------------------------------------
  // 5. MEMUAT HASIL ANALISIS
  // ------------------------------------------------------------------
  async function loadAnalysis() {
    if (state.controller) state.controller.abort();      // batalkan request lama
    const ctrl = (state.controller = new AbortController());

    setLoading(true);
    hideError();
    const params = filterParams();
    el('btnDownload').href = '/api/download?' + params;

    try {
      const data = await getJSON('/api/analysis?' + params, ctrl.signal);
      if (ctrl !== state.controller) return;

      state.data = data;
      el('countInfo').innerHTML =
        `Menampilkan <strong>${num(data.total)}</strong> dari <strong>${num(state.meta.total)}</strong> kejadian gempa`;

      if (data.empty) {
        toggleContent(false);
      } else {
        toggleContent(true);
        renderOverview(data);
        state.dirty = new Set(['peta', 'cluster', 'dist', 'data']);
        renderTab(state.tab);
      }
    } catch (err) {
      if (err.name !== 'AbortError') showError(err.message);
    } finally {
      if (ctrl === state.controller) setLoading(false);
    }
  }

  // ------------------------------------------------------------------
  // 6. RINGKASAN: METRIK, RINGKASAN TEKS, INSIGHT
  // ------------------------------------------------------------------
  function renderOverview(d) {
    const s = d.stats;
    el('mTotal').textContent = num(s.total);
    el('mMean').textContent = num(s.rata_mag, 2);
    el('mMeanSub').textContent = 'Kategori ' + s.kategori_rata.toLowerCase();
    el('mMax').textContent = num(s.mag_maks, 1);
    el('mMaxSub').textContent = 'Kategori ' + s.kategori_maks.toLowerCase();
    el('mCluster').textContent = num(s.jumlah_cluster);
    el('mNoise').textContent = num(s.jumlah_noise);
    el('mNoiseSub').textContent = num(s.persen_noise, 1) + '% dari data';

    el('summaryList').innerHTML = d.ringkasan.map((t) => `<li>${md(t)}</li>`).join('');

    el('insights').innerHTML = d.insights.map((k) => `
      <div class="insight">
        <div class="judul">${esc(k.judul)}</div>
        <div class="isi">${esc(k.isi)}</div>
        <div class="sub">${esc(k.sub)}</div>
      </div>`).join('');
  }

  // ------------------------------------------------------------------
  // 7. TAB
  // ------------------------------------------------------------------
  function bindTabs() {
    $$('.tab').forEach((btn) => btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      $$('.tab').forEach((b) => b.classList.toggle('active', b === btn));
      $$('.panel').forEach((p) => { p.hidden = p.id !== 'panel-' + state.tab; });
      renderTab(state.tab);

      // Grafik yang digambar saat tab tersembunyi perlu disesuaikan ukurannya
      if (window.Plotly) {
        $$('.js-plotly-plot', el('panel-' + state.tab))
          .forEach((g) => Plotly.Plots.resize(g));
      }
    }));
  }

  function renderTab(tab) {
    if (!state.data || state.data.empty || !state.dirty.has(tab)) return;
    state.dirty.delete(tab);

    if (tab === 'data') { renderStats(state.data.describe); loadTable(); return; }
    if (!window.Plotly) {
      showError('Library grafik (Plotly) gagal dimuat. Periksa koneksi internet lalu muat ulang halaman.');
      return;
    }
    if (tab === 'peta') renderMap(state.data);
    if (tab === 'cluster') renderCluster(state.data);
    if (tab === 'dist') renderDist(state.data);
  }

  // ------------------------------------------------------------------
  // 8. BANTUAN GRAFIK
  // ------------------------------------------------------------------
  /** Layout dasar Plotly: transparan, gelap, font Poppins. */
  function layout(title, extra = {}) {
    const L = {
      title: { text: title, x: 0.02, font: { size: 15 } },
      paper_bgcolor: 'rgba(0,0,0,0)',
      plot_bgcolor: 'rgba(0,0,0,0)',
      font: { family: 'Poppins, sans-serif', color: '#e2e8f0' },
      margin: { l: 55, r: 20, t: 50, b: 50 },
      separators: ',.',                    // format angka Indonesia
      legend: { bgcolor: 'rgba(0,0,0,0)' },
      ...extra,
    };
    L.xaxis = { gridcolor: GRID, zeroline: false, ...(extra.xaxis || {}) };
    L.yaxis = { gridcolor: GRID, zeroline: false, ...(extra.yaxis || {}) };
    return L;
  }

  const draw = (id, traces, lay) => Plotly.react(id, traces, lay, PLOT_CONFIG);

  /** Mengelompokkan indeks titik berdasarkan nama cluster. */
  function groupByCluster(points) {
    const groups = {};
    points.cluster.forEach((c, i) => { (groups[c] = groups[c] || []).push(i); });
    return groups;
  }

  const pick = (arr, idx) => idx.map((i) => arr[i]);
  const sizeOf = (mag) => 4 + Math.max(0, mag) * 1.6;   // makin kuat, makin besar

  // ------------------------------------------------------------------
  // 9. TAB PETA
  // ------------------------------------------------------------------
  function renderMap(d) {
    const p = d.points;
    const groups = groupByCluster(p);

    const traces = state.meta.cluster_labels
      .filter((l) => groups[l])
      .map((l) => {
        const idx = groups[l];
        return {
          type: 'scattergeo',
          mode: 'markers',
          name: l,
          lat: pick(p.lat, idx),
          lon: pick(p.lon, idx),
          text: pick(p.place, idx),
          customdata: idx.map((i) => [p.mag[i], p.depth[i]]),
          marker: {
            size: idx.map((i) => sizeOf(p.mag[i])),
            color: state.meta.color_map[l],
            opacity: 0.8,
            line: { width: 0.5, color: 'rgba(255,255,255,0.35)' },
          },
          hovertemplate:
            '<b>%{text}</b><br>Magnitudo: %{customdata[0]}' +
            '<br>Kedalaman: %{customdata[1]} km<extra>%{fullData.name}</extra>',
        };
      });

    draw('chMap', traces, layout('', {
      margin: { l: 0, r: 0, t: 10, b: 0 },
      legend: { title: { text: 'Kelompok' }, bgcolor: 'rgba(0,0,0,0)' },
      geo: {
        projection: { type: el('projSelect').value },
        bgcolor: 'rgba(0,0,0,0)',
        showland: true, landcolor: '#1b2436',
        showocean: true, oceancolor: '#0b1220',
        showcountries: true, countrycolor: '#33415c',
        showcoastlines: true, coastlinecolor: '#475569',
        showframe: false,
      },
    }));
  }

  // ------------------------------------------------------------------
  // 10. TAB ANALISIS CLUSTER
  // ------------------------------------------------------------------
  function renderCluster(d) {
    const rows = d.cluster_summary;
    const cmap = state.meta.color_map;
    const maxJumlah = Math.max(...rows.map((r) => r.jumlah));

    // Tabel ringkasan
    el('clusterTable').innerHTML = `
      <thead><tr>
        <th>Kelompok</th><th>Jumlah Gempa</th>
        <th class="num">Rata-rata Magnitudo</th><th class="num">Magnitudo Tertinggi</th>
        <th class="num">Rata-rata Kedalaman (km)</th>
        <th class="num">Titik Pusat (Lintang)</th><th class="num">Titik Pusat (Bujur)</th>
        <th>Wilayah Paling Sering Muncul</th>
      </tr></thead>
      <tbody>${rows.map((r) => `
        <tr>
          <td><span class="cell-dot" style="--c:${cmap[r.cluster_label]}"><i></i>${esc(r.cluster_label)}</span></td>
          <td><div class="bar"><div class="track"><span class="fill" style="width:${r.jumlah / maxJumlah * 100}%"></span></div><span class="val">${num(r.jumlah)}</span></div></td>
          <td class="num">${num(r.rata_mag, 2)}</td>
          <td class="num">${num(r.mag_maks, 1)}</td>
          <td class="num">${num(r.rata_depth, 1)}</td>
          <td class="num">${num(r.lat_pusat, 2)}</td>
          <td class="num">${num(r.lon_pusat, 2)}</td>
          <td>${esc(r.wilayah)}</td>
        </tr>`).join('')}
      </tbody>`;

    const labels = rows.map((r) => r.cluster_label);
    const values = rows.map((r) => r.jumlah);
    const colors = labels.map((l) => cmap[l]);

    // Bar chart
    draw('chBar', [{
      type: 'bar', x: labels, y: values,
      marker: { color: colors },
      text: values.map((v) => num(v)), textposition: 'outside', cliponaxis: false,
      hovertemplate: '%{x}: %{y} gempa<extra></extra>',
    }], layout('Jumlah Gempa per Kelompok', {
      xaxis: { title: 'Kelompok' }, yaxis: { title: 'Jumlah gempa' },
    }));

    // Donut chart
    draw('chPie', [{
      type: 'pie', labels, values, hole: 0.55,
      marker: { colors, line: { color: '#0b0f19', width: 2 } },
      textinfo: 'percent', sort: false,
      hovertemplate: '%{label}<br>%{value} gempa (%{percent})<extra></extra>',
    }], layout('Porsi Tiap Kelompok', { margin: { l: 20, r: 20, t: 50, b: 20 } }));
  }

  // ------------------------------------------------------------------
  // 11. TAB DISTRIBUSI
  // ------------------------------------------------------------------
  function renderDist(d) {
    const p = d.points;
    const cmap = state.meta.color_map;

    // Histogram + box plot di atasnya
    draw('chMag', [
      {
        type: 'histogram', x: p.mag, nbinsx: 30, xaxis: 'x', yaxis: 'y',
        marker: { color: '#ff6b35' }, showlegend: false,
        hovertemplate: 'Magnitudo %{x}<br>Jumlah gempa: %{y}<extra></extra>',
      },
      {
        type: 'box', x: p.mag, xaxis: 'x', yaxis: 'y2', boxpoints: 'outliers',
        marker: { color: '#ffb590' }, line: { color: '#ffb590' },
        showlegend: false, hoverinfo: 'x',
      },
    ], layout('Sebaran Magnitudo', {
      bargap: 0.05,
      xaxis: { title: 'Magnitudo' },
      yaxis: { title: 'Jumlah gempa', domain: [0, 0.74] },
      yaxis2: { domain: [0.79, 1], showticklabels: false, zeroline: false, gridcolor: GRID },
    }));

    // Kategori kekuatan
    draw('chKatMag', [{
      type: 'bar', x: d.kat_mag.labels, y: d.kat_mag.values,
      marker: { color: '#ff9f1c' },
      text: d.kat_mag.values.map((v) => num(v)), textposition: 'outside', cliponaxis: false,
      hovertemplate: '%{x}: %{y} gempa<extra></extra>',
    }], layout('Jumlah Gempa Menurut Kategori Kekuatan', {
      xaxis: { title: 'Kategori' }, yaxis: { title: 'Jumlah gempa' },
    }));

    // Kategori kedalaman (horizontal)
    draw('chKatDepth', [{
      type: 'bar', orientation: 'h', x: d.kat_depth.values, y: d.kat_depth.labels,
      marker: { color: '#7c5cff' },
      text: d.kat_depth.values.map((v) => num(v)), textposition: 'outside', cliponaxis: false,
      hovertemplate: '%{y}: %{x} gempa<extra></extra>',
    }], layout('Jumlah Gempa Menurut Kedalaman', {
      margin: { l: 150, r: 40, t: 50, b: 50 },
      xaxis: { title: 'Jumlah gempa' },
      yaxis: { autorange: 'reversed' },
    }));

    // Scatter kekuatan vs kedalaman (sumbu Y dibalik: dalam = ke bawah)
    const groups = groupByCluster(p);
    const sc = state.meta.cluster_labels.filter((l) => groups[l]).map((l) => ({
      type: 'scattergl', mode: 'markers', name: l,
      x: pick(p.mag, groups[l]), y: pick(p.depth, groups[l]),
      text: pick(p.place, groups[l]),
      marker: { color: cmap[l], size: 7, opacity: 0.7 },
      hovertemplate: '<b>%{text}</b><br>Magnitudo: %{x}<br>Kedalaman: %{y} km<extra>%{fullData.name}</extra>',
    }));
    draw('chScatter', sc, layout('Hubungan Kekuatan dan Kedalaman Gempa', {
      xaxis: { title: 'Magnitudo (kekuatan)' },
      yaxis: { title: 'Kedalaman (km)', autorange: 'reversed' },
      legend: { title: { text: 'Kelompok' }, bgcolor: 'rgba(0,0,0,0)' },
    }));

    // Tren harian (jika ada kolom waktu)
    el('trendCard').hidden = !d.trend;
    if (d.trend) {
      draw('chTrend', [{
        type: 'scatter', mode: 'lines', x: d.trend.x, y: d.trend.y,
        fill: 'tozeroy', line: { color: '#00d4ff', width: 2 },
        fillcolor: 'rgba(0,212,255,0.18)',
        hovertemplate: '%{x}<br>%{y} gempa<extra></extra>',
      }], layout('Jumlah Gempa per Hari', {
        xaxis: { title: 'Tanggal' }, yaxis: { title: 'Jumlah gempa' },
      }));
    }
  }

  // ------------------------------------------------------------------
  // 12. TAB DATA: TABEL, PENCARIAN, URUTAN, HALAMAN
  // ------------------------------------------------------------------
  function tableColumns() {
    const cols = [
      { key: 'place', label: 'Lokasi' },
      { key: 'mag', label: 'Magnitudo', num: true, dec: 1 },
      { key: 'depth', label: 'Kedalaman (km)', num: true, dec: 1 },
      { key: 'latitude', label: 'Lintang', num: true, dec: 3 },
      { key: 'longitude', label: 'Bujur', num: true, dec: 3 },
      { key: 'cluster_label', label: 'Kelompok', dot: true },
      { key: 'kategori_magnitudo', label: 'Kekuatan' },
      { key: 'kategori_kedalaman', label: 'Kedalaman' },
    ];
    if (state.meta.has_time) cols.push({ key: 'time', label: 'Waktu (UTC)' });
    return cols;
  }

  async function loadTable() {
    const t = state.table;
    const token = ++t.token;                       // abaikan respons yang sudah usang
    const p = filterParams();
    p.set('page', t.page);
    p.set('sort', t.sort);
    p.set('order', t.order);
    p.set('q', t.q);
    p.set('per_page', 15);

    try {
      const data = await getJSON('/api/table?' + p);
      if (token !== t.token) return;
      t.page = data.page;
      renderTable(data);
    } catch (err) {
      showError(err.message);
    }
  }

  function renderTable(data) {
    const t = state.table;
    const cols = tableColumns();
    const cmap = state.meta.color_map;

    const head = cols.map((c) => {
      const dir = t.sort === c.key ? t.order : '';
      return `<th class="sortable ${c.num ? 'num' : ''}" data-key="${c.key}" data-dir="${dir}">${esc(c.label)}</th>`;
    }).join('');

    const body = data.rows.length
      ? data.rows.map((r) => `<tr>${cols.map((c) => {
          const v = r[c.key];
          if (c.num) return `<td class="num">${num(v, c.dec)}</td>`;
          if (c.dot) return `<td><span class="cell-dot" style="--c:${cmap[v] || '#64748b'}"><i></i>${esc(v)}</span></td>`;
          return `<td>${esc(v ?? '-')}</td>`;
        }).join('')}</tr>`).join('')
      : `<tr><td colspan="${cols.length}" style="text-align:center;color:var(--muted)">Tidak ada data yang cocok dengan pencarian.</td></tr>`;

    el('dataTable').innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;

    // Klik judul kolom untuk mengurutkan
    $$('#dataTable th.sortable').forEach((th) => th.addEventListener('click', () => {
      const key = th.dataset.key;
      if (t.sort === key) t.order = t.order === 'asc' ? 'desc' : 'asc';
      else { t.sort = key; t.order = 'desc'; }
      t.page = 1;
      loadTable();
    }));

    // Pagination
    el('pager').innerHTML = `
      <span class="info">Halaman ${num(data.page)} dari ${num(data.pages)} (${num(data.total)} data)</span>
      <span class="btns">
        <button type="button" class="btn ghost small" id="pgPrev" ${data.page <= 1 ? 'disabled' : ''}>Sebelumnya</button>
        <button type="button" class="btn ghost small" id="pgNext" ${data.page >= data.pages ? 'disabled' : ''}>Berikutnya</button>
      </span>`;
    el('pgPrev').addEventListener('click', () => { t.page--; loadTable(); });
    el('pgNext').addEventListener('click', () => { t.page++; loadTable(); });
  }

  function renderStats(desc) {
    const rows = ['count', 'mean', 'std', 'min', '25%', '50%', '75%', 'max'];
    el('statsTable').innerHTML = `
      <thead><tr><th>Statistik</th><th class="num">mag</th><th class="num">depth</th></tr></thead>
      <tbody>${rows.map((k) => `
        <tr><td>${k}</td><td class="num">${num(desc.mag[k], 2)}</td><td class="num">${num(desc.depth[k], 2)}</td></tr>`).join('')}
      </tbody>`;
  }

  function bindTable() {
    let timer;
    el('tableSearch').addEventListener('input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        state.table.q = e.target.value.trim();
        state.table.page = 1;
        loadTable();
      }, 300);
    });
  }

  // ------------------------------------------------------------------
  // 13. LAIN-LAIN & INISIALISASI
  // ------------------------------------------------------------------
  function bindMisc() {
    // Ganti bentuk peta tanpa memuat ulang data
    el('projSelect').addEventListener('change', () => {
      if (state.data && !state.data.empty && window.Plotly) renderMap(state.data);
    });
    // Tombol filter untuk layar kecil
    el('filterToggle').addEventListener('click', () => el('sidebar').classList.toggle('open'));
  }

  async function init() {
    try {
      state.meta = await getJSON('/api/meta');
    } catch (err) {
      showError('Gagal memuat informasi data (' + err.message + '). Pastikan server Flask berjalan.');
      el('countInfo').textContent = 'Data tidak tersedia';
      return;
    }

    el('dateField').hidden = !state.meta.has_time;
    buildFilters();
    bindTabs();
    bindTable();
    bindMisc();
    await loadAnalysis();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
