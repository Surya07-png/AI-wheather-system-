import { apiRequest } from './api.js';
import { esc, levelColor, levelLabel, statusLabel, typeLabel } from './ui.js';

const CITY_CENTER = [12.94, 74.86];
const MAP_CONFIG = window.__CIVICPULSE_CONFIG__ || {};
// Canonical OSM standard tile URL. A provider configured through the backend
// runtime config must be an OSM-based service with its own attribution.
const TILE_URL = MAP_CONFIG.TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const PROVIDER_ATTRIBUTION =
  MAP_CONFIG.TILE_ATTRIBUTION ||
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const TILE_ATTRIBUTION = `${PROVIDER_ATTRIBUTION} · Boundaries: <a href="https://kgis.ksrsac.in/" target="_blank" rel="noopener">KGIS / KSRSAC</a>`;

const STATUS_COLORS = {
  open: '#ef4444',
  in_progress: '#f59e0b',
  resolved: '#14b8a6',
};

const TYPE_COLORS = {
  overflowing_bin: '#22d3ee',
  illegal_dumping: '#a78bfa',
  blocked_drain: '#60a5fa',
  waterlogging: '#38bdf8',
  fallen_tree: '#fb923c',
};

const TYPES = [
  'overflowing_bin',
  'illegal_dumping',
  'blocked_drain',
  'waterlogging',
  'fallen_tree',
];

let instanceSeq = 0;
let leafletPromise = null;

function ensureLeafletLoaded() {
  if (window.L) return Promise.resolve(window.L);
  if (!leafletPromise) {
    leafletPromise = new Promise((resolve, reject) => {
      if (!document.querySelector('link[data-leaflet-css]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'vendor/leaflet/leaflet.css';
        link.dataset.leafletCss = '1';
        document.head.appendChild(link);
      }
      const script = document.createElement('script');
      script.src = 'vendor/leaflet/leaflet.js';
      script.async = true;
      script.onload = () => (window.L ? resolve(window.L) : reject(new Error('Leaflet failed to initialize')));
      script.onerror = () => reject(new Error('Unable to load Leaflet script'));
      document.head.appendChild(script);
    });
  }
  return leafletPromise;
}

const normalize = (value) => String(value || '').trim().toUpperCase();

function qs(params) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') out.set(key, String(value));
  }
  const query = out.toString();
  return query ? `?${query}` : '';
}

/**
 * Leaflet map over verified KGIS ward polygons.
 *
 * `mode: 'admin'` adds privacy-safe complaint markers (id/category/status/
 * severity only), live stats refresh, and marker filters.
 * `mode: 'citizen'` shows only aggregated ward counts and risk.
 */
export function createWardMap({
  root,
  mode = 'citizen',
  riskItems = [],
  simulated = false,
  selectedWardNo = null,
  markerFilters = {},
  onWardSelect = null,
  onPointClick = null,
  autoRefreshMs = 30000,
} = {}) {
  instanceSeq += 1;
  const suffix = `gis${instanceSeq}`;
  const isAdmin = mode === 'admin';
  let destroyed = false;
  let map = null;
  let timer = null;
  let pinLayer = null;
  let geo = null;
  let stats = null;
  let geoLayer = null;
  let markerLayer = null;
  let selectedNo = selectedWardNo;
  let layersByNo = new Map();

  root.innerHTML = `
    <div class="gis-root" data-gis-root>
      <div class="gis-toolbar">
        <div class="gis-search">
          <label for="${suffix}-search">Find ward</label>
          <input id="${suffix}-search" data-gis-search list="${suffix}-wards" placeholder="Number or name, e.g. 31 / Bejai" autocomplete="off">
          <datalist id="${suffix}-wards" data-gis-options></datalist>
        </div>
        <select data-gis-select aria-label="Select ward"><option value="">All wards</option></select>
        <button type="button" class="btn o s" data-gis-fit>Fit city</button>
        <button type="button" class="btn o s" data-gis-reset>Reset</button>
        <label class="gis-check"><input type="checkbox" data-gis-boundaries checked> Boundaries</label>
      </div>
      ${
        isAdmin
          ? `<div class="gis-toolbar gis-filters">
              <select data-gis-status aria-label="Complaint status filter">
                <option value="">All statuses</option>
                <option value="open">Open</option>
                <option value="in_progress">In progress</option>
                <option value="resolved">Resolved</option>
              </select>
              <select data-gis-type aria-label="Complaint category filter">
                <option value="">All categories</option>
                ${TYPES.map((t) => `<option value="${t}">${esc(typeLabel(t))}</option>`).join('')}
              </select>
              <select data-gis-severity aria-label="Complaint severity filter">
                <option value="">All severities</option>
                <option value="1">Severity 1</option>
                <option value="2">Severity 2</option>
                <option value="3">Severity 3</option>
              </select>
              <label class="gis-check"><input type="checkbox" data-gis-only-selected> Selected ward only</label>
              <button type="button" class="btn s" data-gis-refresh>Refresh data</button>
            </div>`
          : ''
      }
      ${simulated ? '<div class="sim-banner gis-sim" role="status"><span><strong>SIMULATED MODE:</strong> Ward colours use demo rainfall, not live telemetry.</span></div>' : ''}
      <div class="gis-layout">
        <div class="gis-map" data-gis-map role="application" aria-label="Interactive Mangaluru ward map"></div>
        <aside class="gis-panel" data-gis-panel aria-live="polite">Loading verified ward boundaries…</aside>
      </div>
      <div class="gis-legend">
        <span><i style="background:#14b8a6"></i>Low</span>
        <span><i style="background:#f59e0b"></i>Moderate</span>
        <span><i style="background:#fb923c"></i>High</span>
        <span><i style="background:#ef4444"></i>Severe</span>
        ${
          isAdmin
            ? '<span class="gis-legend-sep"></span><span><i class="ring" style="border-color:#ef4444"></i>Open</span><span><i class="ring" style="border-color:#f59e0b"></i>In progress</span><span><i class="ring" style="border-color:#14b8a6"></i>Resolved</span><small>Marker size = severity; fill = category.</small>'
            : ''
        }
      </div>
    </div>
  `;

  const panel = root.querySelector('[data-gis-panel]');
  const selectEl = root.querySelector('[data-gis-select]');
  const searchEl = root.querySelector('[data-gis-search]');
  const optionsEl = root.querySelector('[data-gis-options]');
  const mapEl = root.querySelector('[data-gis-map]');

  function setPin(lat, lng, { fly = true } = {}) {
    const L = window.L;
    if (!L || !map || destroyed || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (pinLayer) map.removeLayer(pinLayer);
    pinLayer = L.circleMarker([lat, lng], {
      radius: 9,
      color: '#ffffff',
      weight: 3,
      fillColor: '#2dd4bf',
      fillOpacity: 0.95,
    }).addTo(map);
    if (fly) map.setView([lat, lng], Math.max(map.getZoom(), 14));
  }

  ensureLeafletLoaded()
    .then((L) => {
      if (destroyed) return;
      startMap(L);
    })
    .catch(() => {
      if (panel) {
        panel.innerHTML = '<div class="err" role="alert">Leaflet failed to load. Check the local map assets.</div>';
      }
    });

  let refreshRef = async () => {};
  let selectWardRef = () => {};

  function startMap(L) {
    map = L.map(mapEl, { zoomControl: false, preferCanvas: true }).setView(CITY_CENTER, 11);
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: TILE_ATTRIBUTION,
      updateWhenIdle: true,
      updateWhenZooming: false,
      keepBuffer: 2,
      detectRetina: false,
    }).addTo(map);
    markerLayer = L.layerGroup().addTo(map);
    if (onPointClick) {
      map.on('click', (e) => {
        setPin(e.latlng.lat, e.latlng.lng, { fly: false });
        onPointClick({ lat: e.latlng.lat, lng: e.latlng.lng });
      });
    }

  const riskByNo = new Map();
  const riskByName = new Map();
  for (const item of riskItems || []) {
    if (item.wardNo !== undefined && item.wardNo !== null) {
      riskByNo.set(Number(item.wardNo), item);
    }
    const name = normalize(item.officialName || item.wardName || item.name);
    if (name) riskByName.set(name, item);
  }

  function riskFor(props) {
    return riskByNo.get(props.wardNo) || riskByName.get(normalize(props.wardName));
  }

  // Expose flood-risk areas to the context-aware cursor without changing any
  // map behaviour or altering the verified boundary data. Hovering a risky
  // polygon takes precedence; a selected risky ward remains flagged elsewhere.
  let hoverFloodLevel = null;
  let selectedFloodLevel = null;

  function floodLevel(risk) {
    const level = String(risk?.level || '').toLowerCase();
    return ['moderate', 'high', 'severe'].includes(level) ? level : null;
  }

  function applyFloodRiskFlag() {
    const level = hoverFloodLevel || selectedFloodLevel;
    if (level) mapEl.dataset.floodRisk = level;
    else delete mapEl.dataset.floodRisk;
  }

  function updateFloodRiskFlag(wardNo) {
    const layer = wardNo ? layersByNo.get(Number(wardNo)) : null;
    selectedFloodLevel = layer ? floodLevel(riskFor(layer.feature.properties)) : null;
    applyFloodRiskFlag();
  }

  function statsFor(wardNo) {
    return stats?.items?.find((item) => item.wardNo === wardNo) || null;
  }

  function styleFor(risk) {
    const level = risk?.level || 'low';
    return {
      color: levelColor(level),
      weight: 1.4,
      opacity: 0.95,
      fillColor: levelColor(level),
      fillOpacity: 0.22,
    };
  }

  function popupHtml(props, risk, stat) {
    const level = risk?.level || 'unscored';
    return `
      <div class="gis-popup">
        <b>Ward ${props.wardNo} · ${esc(props.wardName)}</b><br>
        <span>Risk: ${esc(levelLabel(level))}${risk ? ` (${risk.score}/100)` : ' — no score yet'}</span><br>
        <span>Reports: ${stat ? stat.counts.total : 0} · Open: ${stat ? stat.counts.open : 0} · Resolved: ${stat ? stat.counts.resolved : 0}</span><br>
        <small>KGIS code ${esc(props.kgisWardCode || '—')}</small>
      </div>
    `;
  }

  function panelHtml(props) {
    const risk = riskFor(props);
    const stat = statsFor(props.wardNo);
    const counts = stat?.counts || {
      total: 0,
      open: 0,
      inProgress: 0,
      resolved: 0,
      maxSeverity: 0,
      byType: {},
    };
    const typeRows = TYPES.map(
      (type) =>
        `<div class="gis-stat-row"><span>${esc(typeLabel(type))}</span><b>${counts.byType?.[type] || 0}</b></div>`,
    ).join('');

    return `
      <div class="gis-panel-head">
        <small>Selected ward</small>
        <h3>${props.wardNo} · ${esc(props.wardName)}</h3>
        <span class="chip ${risk?.simulated ? 'sim' : ''}">${risk?.simulated ? 'SIMULATED RISK' : risk ? 'Verified KGIS boundary' : 'No risk score'}</span>
      </div>
      <div class="gis-panel-grid">
        <div><small>Flood risk</small><div class="big" style="font-size:30px;color:${levelColor(risk?.level || 'low')}">${risk ? risk.score : '—'}</div></div>
        <div><small>Total reports</small><div class="big" style="font-size:30px">${counts.total}</div></div>
        <div><small>Open</small><div class="big" style="font-size:24px;color:${STATUS_COLORS.open}">${counts.open}</div></div>
        <div><small>Resolved</small><div class="big" style="font-size:24px;color:${STATUS_COLORS.resolved}">${counts.resolved}</div></div>
      </div>
      <div class="gis-stat-list">
        <div class="gis-stat-row"><span>In progress</span><b>${counts.inProgress}</b></div>
        <div class="gis-stat-row"><span>Max severity</span><b>${counts.maxSeverity || '—'}</b></div>
        ${typeRows}
      </div>
      <div class="gis-panel-foot">
        <small>Complaint counts are live aggregates. Markers show category, status, and severity only — never reporter details.</small>
      </div>
    `;
  }

  function highlight(wardNo) {
    for (const [no, layer] of layersByNo) {
      const risk = riskFor(layer.feature.properties);
      layer.setStyle({
        ...styleFor(risk),
        weight: no === wardNo ? 3 : 1.4,
        fillOpacity: no === wardNo ? 0.42 : 0.22,
      });
    }
  }

  function selectWard(wardNo, { fly = true, latlng = null } = {}) {
    const layer = layersByNo.get(Number(wardNo));
    if (!layer) return;
    selectedNo = Number(wardNo);
    selectEl.value = String(selectedNo);
    updateFloodRiskFlag(selectedNo);
    highlight(selectedNo);
    panel.innerHTML = panelHtml(layer.feature.properties);
    if (fly) map.flyToBounds(layer.getBounds(), { padding: [28, 28], maxZoom: 14, duration: 0.6 });
    if (onWardSelect) {
      onWardSelect({
        wardNo: selectedNo,
        properties: layer.feature.properties,
        latlng: latlng ? { lat: latlng.lat, lng: latlng.lng } : null,
      });
    }
    if (isAdmin && root.querySelector('[data-gis-only-selected]')?.checked) {
      refreshMarkers();
    }
  }

  function clearSelection() {
    selectedNo = null;
    selectEl.value = '';
    updateFloodRiskFlag(null);
    highlight(null);
    if (geoLayer) {
      panel.innerHTML = `
        <div class="gis-panel-head"><small>City overview</small><h3>60 verified MCC wards</h3></div>
        <div class="gis-stat-list">
          <div class="gis-stat-row"><span>Total complaints</span><b>${stats?.totals?.total ?? 0}</b></div>
          <div class="gis-stat-row"><span>Open</span><b>${stats?.totals?.open ?? 0}</b></div>
          <div class="gis-stat-row"><span>Resolved</span><b>${stats?.totals?.resolved ?? 0}</b></div>
        </div>
        <div class="gis-panel-foot"><small>Click any boundary to inspect its risk and complaint summary.</small></div>
      `;
    }
    map.setView(CITY_CENTER, 11);
    if (isAdmin && root.querySelector('[data-gis-only-selected]')?.checked) refreshMarkers();
  }

  function renderOptions() {
    if (!geo) return;
    const features = [...geo.features].sort((a, b) => a.properties.wardNo - b.properties.wardNo);
    optionsEl.innerHTML = features
      .map(
        (f) =>
          `<option value="${f.properties.wardNo}">${String(f.properties.wardNo).padStart(2, '0')} · ${esc(f.properties.wardName)}</option>`,
      )
      .join('');
    selectEl.innerHTML =
      '<option value="">All wards</option>' +
      features
        .map(
          (f) =>
            `<option value="${f.properties.wardNo}">${String(f.properties.wardNo).padStart(2, '0')} · ${esc(f.properties.wardName)}</option>`,
        )
        .join('');
    selectEl.value = selectedNo ? String(selectedNo) : '';
  }

  function renderGeoJson() {
    if (geoLayer) map.removeLayer(geoLayer);
    layersByNo = new Map();
    geoLayer = L.geoJSON(geo, {
      style: (feature) => styleFor(riskFor(feature.properties)),
      onEachFeature: (feature, layer) => {
        layersByNo.set(feature.properties.wardNo, layer);
        const risk = riskFor(feature.properties);
        layer.bindTooltip(`Ward ${feature.properties.wardNo} · ${feature.properties.wardName}`, {
          sticky: true,
        });
        layer.bindPopup(() => popupHtml(feature.properties, riskFor(feature.properties), statsFor(feature.properties.wardNo)));
        layer.on('click', (e) =>
          selectWard(feature.properties.wardNo, { fly: false, latlng: e.latlng }),
        );
        // Canvas paths are not individual DOM nodes, so reflect hovered risk on
        // the map container; the cursor reads this without touching Leaflet state.
        layer.on('mouseover', () => {
          hoverFloodLevel = floodLevel(riskFor(feature.properties));
          applyFloodRiskFlag();
        });
        layer.on('mouseout', () => {
          hoverFloodLevel = null;
          applyFloodRiskFlag();
        });
      },
    });
    geoLayer.addTo(map);
    if (selectedNo) highlight(selectedNo);
  }

  function currentMarkerFilters() {
    const filters = { ...markerFilters };
    if (isAdmin) {
      filters.status = root.querySelector('[data-gis-status]')?.value || undefined;
      filters.type = root.querySelector('[data-gis-type]')?.value || undefined;
      filters.severity = root.querySelector('[data-gis-severity]')?.value || undefined;
      if (root.querySelector('[data-gis-only-selected]')?.checked && selectedNo) {
        const layer = layersByNo.get(selectedNo);
        filters.wardId = layer ? null : undefined;
        if (layer) {
          // Map markers use DB ward ids; resolve from the risk item when possible.
          const risk = riskFor(layer.feature.properties);
          filters.wardId = risk?.wardId ?? undefined;
        }
      }
    }
    return filters;
  }

  async function refreshMarkers() {
    if (!isAdmin || destroyed) return;
    try {
      const res = await apiRequest(`/admin/reports/map${qs(currentMarkerFilters())}`);
      map.removeLayer(markerLayer);
      markerLayer = L.layerGroup();
      for (const r of res.items || []) {
        if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) continue;
        const marker = L.circleMarker([r.lat, r.lng], {
          radius: 4 + Number(r.severity || 1) * 1.6,
          color: STATUS_COLORS[r.status] || '#94a3b8',
          weight: 2.2,
          fillColor: TYPE_COLORS[r.type] || '#94a3b8',
          fillOpacity: 0.8,
        });
        marker.bindTooltip(
          `#${r.id} · ${esc(typeLabel(r.type))} · ${esc(statusLabel(r.status))} · severity ${r.severity}`,
          { sticky: true },
        );
        marker.bindPopup(`
          <div class="gis-popup">
            <b>Report #${r.id}</b><br>
            <span>${esc(typeLabel(r.type))} · ${esc(statusLabel(r.status))} · severity ${r.severity}</span><br>
            <small>Ward ${r.wardNo ?? '—'} · ${esc(r.wardName || '')}</small>
          </div>
        `);
        marker.on('click', () => {
          if (r.wardNo) selectWard(r.wardNo, { fly: true });
        });
        marker.addTo(markerLayer);
      }
      markerLayer.addTo(map);
    } catch {
      // Markers are secondary; keep the boundary map usable if this feed fails.
    }
  }

  async function refreshStats() {
    if (destroyed) return;
    try {
      stats = await apiRequest('/wards/map/stats');
      if (geoLayer) renderGeoJson();
      if (selectedNo) updateFloodRiskFlag(selectedNo);
      if (selectedNo) {
        const layer = layersByNo.get(selectedNo);
        if (layer) panel.innerHTML = panelHtml(layer.feature.properties);
      } else {
        clearSelection();
      }
    } catch {
      // Keep previously loaded stats.
    }
  }

  async function refresh() {
    await Promise.all([refreshStats(), refreshMarkers()]);
  }

  root.querySelector('[data-gis-fit]')?.addEventListener('click', () => {
    if (geoLayer) map.fitBounds(geoLayer.getBounds(), { padding: [22, 22] });
  });
  root.querySelector('[data-gis-reset]')?.addEventListener('click', clearSelection);
  root.querySelector('[data-gis-boundaries]')?.addEventListener('change', (e) => {
    if (!geoLayer) return;
    if (e.target.checked) geoLayer.addTo(map);
    else map.removeLayer(geoLayer);
  });
  root.querySelector('[data-gis-refresh]')?.addEventListener('click', () => refresh());
  for (const attr of ['status', 'type', 'severity']) {
    root.querySelector(`[data-gis-${attr}]`)?.addEventListener('change', () => refreshMarkers());
  }
  root.querySelector('[data-gis-only-selected]')?.addEventListener('change', () => refreshMarkers());
  selectEl.addEventListener('change', (e) => {
    if (e.target.value) selectWard(Number(e.target.value));
    else clearSelection();
  });
  searchEl.addEventListener('change', () => {
    const raw = searchEl.value.trim();
    if (!raw || !geo) return;
    const numeric = Number(raw);
    const feature =
      (Number.isInteger(numeric) && geo.features.find((f) => f.properties.wardNo === numeric)) ||
      geo.features.find((f) => normalize(f.properties.wardName) === normalize(raw));
    if (feature) {
      selectWard(feature.properties.wardNo);
      searchEl.value = '';
    }
  });

  async function init() {
    try {
      const res = await apiRequest('/wards/geojson');
      geo = res.featureCollection;
      if (!geo?.features?.length) throw new Error('No verified ward boundaries returned');
      renderOptions();
      renderGeoJson();
      map.fitBounds(geoLayer.getBounds(), { padding: [18, 18] });
      await refreshStats();
      await refreshMarkers();
      if (selectedNo && layersByNo.has(selectedNo)) {
        selectWard(selectedNo, { fly: false });
      } else {
        clearSelection();
      }
      if (autoRefreshMs > 0 && isAdmin && !document.hidden) {
        timer = setInterval(() => {
          if (!document.hidden) refresh();
        }, autoRefreshMs);
      }
      setTimeout(() => map.invalidateSize(), 0);
    } catch (err) {
      panel.innerHTML = `<div class="err" role="alert">${esc(err.message || 'Unable to load the ward map')}</div>`;
    }
  }

  refreshRef = refresh;
  selectWardRef = selectWard;
  init();
  }

  return {
    refresh: () => refreshRef(),
    selectWard: (wardNo) => selectWardRef(wardNo),
    setPin,
    destroy() {
      destroyed = true;
      if (timer) clearInterval(timer);
      if (map) map.remove();
    },
  };
}
