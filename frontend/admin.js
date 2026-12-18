import { apiRequest, downloadExport, resolveAssetUrl } from './api.js';
import { createWardMap } from './map.js';
import { disposeWardModel, mountWardModel, updateThreeData } from './three-bg.js';
import {
  $,
  $$,
  closeModal,
  emptyBox,
  errorBanner,
  esc,
  fmtIst,
  fmtIstTime,
  levelColor,
  levelLabel,
  loadingBox,
  openModal,
  pagerHtml,
  riskTag,
  statusLabel,
  statusTag,
  svgGroupedBars,
  toast,
  todayIstYmd,
  typeLabel,
} from './ui.js';

export function createAdminController({ onSimulationChanged }) {
  const state = {
    tab: 'home',
    wards: [],
    overview: null,
    overviewActivity: [],
    overviewTimer: null,
    overviewInFlight: false,

    reportsData: null,
    selectedReportIds: new Set(),
    repFilter: {
      status: '',
      wardId: '',
      type: '',
      severity: '',
      q: '',
      from: '',
      to: '',
      sort: 'createdAt:desc',
      page: 1,
    },

    simRain: 140,
    simDuration: 15,

    activityData: null,
    activitySummary: null,
    actFilter: {
      date: todayIstYmd(),
      from: '',
      to: '',
      userId: '',
      user: '',
      role: '',
      action: '',
      entity: '',
      q: '',
      page: 1,
    },

    weeklyData: null,
    selectedWeek: '',
    downloadingFormat: '',

    alertsData: null,

    usersData: null,
    userFilter: { role: '', isActive: '', q: '', page: 1 },

    settings: null,
    riskMap: null,
  };

  function destroyRiskMap() {
    if (state.riskMap) {
      state.riskMap.destroy();
      state.riskMap = null;
    }
  }

  function stopOverviewAutoRefresh() {
    if (state.overviewTimer) {
      clearInterval(state.overviewTimer);
      state.overviewTimer = null;
    }
  }

  function startOverviewAutoRefresh(container) {
    stopOverviewAutoRefresh();
    state.overviewTimer = setInterval(() => {
      if (state.tab === 'home' && !document.hidden && !state.overviewInFlight) {
        loadOverview(container, { silent: true });
      }
    }, 30_000);
  }

  async function ensureWards() {
    if (state.wards.length) return state.wards;
    const res = await apiRequest('/admin/wards/risk');
    state.wards = res.items || [];
    return state.wards;
  }

  // ---------------- 1. OVERVIEW ----------------
  async function loadOverview(container, { silent = false } = {}) {
    if (state.overviewInFlight) return;
    state.overviewInFlight = true;
    if (!silent) {
      container.innerHTML = `<h2>Dashboard overview</h2><p class="sub">Mangaluru real-time operations &amp; flood risk</p>${loadingBox('Loading live KPIs…')}`;
    }

    try {
      const [ov, riskRes, act] = await Promise.all([
        apiRequest('/admin/overview'),
        apiRequest('/admin/wards/risk'),
        apiRequest('/admin/activity?limit=8'),
      ]);
      state.overview = ov;
      state.wards = riskRes.items || [];
      state.overviewActivity = act.items || [];
      onSimulationChanged(Boolean(ov.simulated));
      const maxRain = Math.max(40, ...state.wards.map((w) => Number(w.weather?.rainMm24h ?? 0)));
      updateThreeData({ wards: state.wards, rainMm: maxRain });
      if (state.tab === 'home') {
        renderOverview(container);
        mountWardModel();
        startOverviewAutoRefresh(container);
      }
    } catch (err) {
      if (!silent && state.tab === 'home') {
        container.innerHTML = `<h2>Dashboard overview</h2>${errorBanner(err.message)}`;
      }
    } finally {
      state.overviewInFlight = false;
    }
  }

  function renderOverview(container) {
    const ov = state.overview;
    if (!ov) return;
    const k = ov.kpis;
    const highWard = k.highestRiskWard || { wardName: 'N/A', score: 0, level: 'low' };
    const labels = (ov.last7Days || []).map((d) => d.label);
    const nw = (ov.last7Days || []).map((d) => d.newCount);
    const rs = (ov.last7Days || []).map((d) => d.resolvedCount);

    container.innerHTML = `
      <div class="row between" style="margin-bottom:4px">
        <div>
          <h2>Dashboard overview</h2>
          <p class="sub" style="margin-bottom:8px">Live KPIs in Asia/Kolkata · Last updated ${esc(fmtIstTime(ov.generatedAt))} (auto-refreshes every 30s)</p>
        </div>
        <div class="row" style="margin:0">
          ${ov.simulated ? '<span class="chip sim">SIMULATED</span>' : ''}
          <button class="btn o s" data-act="refresh-overview">Refresh now</button>
        </div>
      </div>

      ${
        ov.simulated
          ? `<div class="sim-banner" role="status">
              <span><strong>SIMULATION MODE ACTIVE:</strong> Risk scores reflect demo rainfall until ${esc(fmtIst(ov.simulationExpiresAt))}.</span>
              <button class="btn o s" data-act="stop-sim">Stop simulation</button>
            </div>`
          : ''
      }

      <div class="grid g4">
        <div class="card kpi"><small>Reports today</small><b>${k.reportsToday}</b></div>
        <div class="card kpi"><small>Open reports</small><b style="color:var(--red)">${k.openNow}</b></div>
        <div class="card kpi"><small>Resolved today</small><b style="color:var(--teal)">${k.resolvedToday}</b></div>
        <div class="card kpi"><small>Alerts in last 24h</small><b style="color:var(--amb)">${k.alertsLast24h}</b></div>
        <div class="card kpi">
          <small>Highest risk ward</small>
          <b style="color:${levelColor(highWard.score)}">${highWard.score}</b>
          <div class="kpi-sub">${esc(highWard.wardName)} (${esc(levelLabel(highWard.level))})</div>
        </div>
        <div class="card kpi"><small>Registered citizens</small><b>${k.registeredCitizens}</b></div>
        <div class="card kpi"><small>Avg fix time (this week)</small><b>${k.avgFixTimeHoursThisWeek} h</b></div>
      </div>

      <div class="grid g2" style="margin-top:14px">
        <div class="card">
          <h3>Last 7 days: New vs Resolved</h3>
          <div class="leg">
            <span><i style="background:var(--blue)"></i>New</span>
            <span><i style="background:var(--teal)"></i>Resolved</span>
          </div>
          ${svgGroupedBars(labels, [{ v: nw, c: '#60a5fa' }, { v: rs, c: '#2dd4bf' }])}
        </div>

        <div class="card">
          <h3>Top 6 risky wards</h3>
          ${
            (ov.topWards || []).length
              ? ov.topWards
                  .map(
                    (w) => `<div style="margin-bottom:11px">
                      <div class="row between" style="margin:0 0 4px">
                        <span>${esc(w.wardName)}</span>
                        <span style="color:${levelColor(w.score)}">${esc(levelLabel(w.level))} · ${w.score}</span>
                      </div>
                      <div class="bar"><i style="width:${w.score}%;background:${levelColor(w.score)}"></i></div>
                    </div>`,
                  )
                  .join('')
              : emptyBox('No ward risk data computed yet.')
          }
        </div>

        <div class="card" style="grid-column:1/-1">
          <h3>Ward flood risk in 3D</h3>
          <div class="m3d" id="m3d" role="img" aria-label="3D model of Mangaluru ward flood risk."></div>
          <small style="color:var(--mute)">Drag to rotate. Column height is risk score; water rises with rainfall.</small>
        </div>

        <div class="card" style="grid-column:1/-1">
          <div class="row between" style="margin-bottom:8px">
            <h3 style="margin:0">Latest activity</h3>
            <button class="btn o s" data-tab="log">View full activity log</button>
          </div>
          ${
            state.overviewActivity.length
              ? `<ul class="log">${state.overviewActivity
                  .map(
                    (l) => `<li>
                      <time>${esc(fmtIst(l.createdAt))}</time>
                      <span><span class="chip ${l.role === 'ADMIN' ? 'a' : ''}">${esc(l.role)}</span> ${esc(l.sentence)}</span>
                    </li>`,
                  )
                  .join('')}</ul>`
              : emptyBox('No activity logged yet.')
          }
        </div>
      </div>
    `;
  }

  // ---------------- 2. REPORTS ----------------
  async function loadReports(container) {
    container.innerHTML = `<h2>Reports management</h2><p class="sub">Filter, search, assign teams, add resolution notes, or bulk update.</p>${loadingBox('Loading ward reports…')}`;
    try {
      await ensureWards();
      const f = state.repFilter;
      const params = new URLSearchParams({
        page: String(f.page),
        limit: '15',
        sort: f.sort,
      });
      if (f.status) params.set('status', f.status);
      if (f.wardId) params.set('wardId', f.wardId);
      if (f.type) params.set('type', f.type);
      if (f.severity) params.set('severity', f.severity);
      if (f.q) params.set('q', f.q);
      if (f.from) params.set('from', f.from);
      if (f.to) params.set('to', f.to);

      state.reportsData = await apiRequest(`/admin/reports?${params.toString()}`);
      renderReports(container);
    } catch (err) {
      container.innerHTML = `<h2>Reports management</h2>${errorBanner(err.message)}`;
    }
  }

  function renderReports(container) {
    const f = state.repFilter;
    const data = state.reportsData;
    const items = data?.items || [];
    const selectedCount = state.selectedReportIds.size;

    container.innerHTML = `
      <h2>Reports management</h2>
      <p class="sub">Status updates record audit history and notify the citizen automatically.</p>

      <form class="card filters-grid" id="rep-filter-form" style="margin-bottom:14px">
        <div>
          <label for="rf-q">Search</label>
          <input id="rf-q" value="${esc(f.q)}" placeholder="Description, reporter, team…">
        </div>
        <div>
          <label for="rf-st">Status</label>
          <select id="rf-st">
            <option value="">All</option>
            <option value="open" ${f.status === 'open' ? 'selected' : ''}>Open</option>
            <option value="in_progress" ${f.status === 'in_progress' ? 'selected' : ''}>In progress</option>
            <option value="resolved" ${f.status === 'resolved' ? 'selected' : ''}>Resolved</option>
          </select>
        </div>
        <div>
          <label for="rf-wd">Ward</label>
          <select id="rf-wd">
            <option value="">All wards</option>
            ${state.wards.map((w) => `<option value="${w.wardId}" ${String(w.wardId) === f.wardId ? 'selected' : ''}>${esc(w.wardName)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label for="rf-ty">Issue type</label>
          <select id="rf-ty">
            <option value="">All types</option>
            <option value="overflowing_bin" ${f.type === 'overflowing_bin' ? 'selected' : ''}>Overflowing bin</option>
            <option value="illegal_dumping" ${f.type === 'illegal_dumping' ? 'selected' : ''}>Illegal dumping</option>
            <option value="blocked_drain" ${f.type === 'blocked_drain' ? 'selected' : ''}>Blocked drain</option>
            <option value="waterlogging" ${f.type === 'waterlogging' ? 'selected' : ''}>Waterlogging</option>
            <option value="fallen_tree" ${f.type === 'fallen_tree' ? 'selected' : ''}>Fallen tree</option>
          </select>
        </div>
        <div>
          <label for="rf-sev">Severity</label>
          <select id="rf-sev">
            <option value="">All severities</option>
            <option value="1" ${f.severity === '1' ? 'selected' : ''}>1 — Minor</option>
            <option value="2" ${f.severity === '2' ? 'selected' : ''}>2 — Serious</option>
            <option value="3" ${f.severity === '3' ? 'selected' : ''}>3 — Urgent</option>
          </select>
        </div>
        <div>
          <label for="rf-from">From</label>
          <input id="rf-from" type="date" value="${esc(f.from)}">
        </div>
        <div>
          <label for="rf-to">To</label>
          <input id="rf-to" type="date" value="${esc(f.to)}">
        </div>
        <div>
          <label for="rf-sort">Sort</label>
          <select id="rf-sort">
            <option value="createdAt:desc" ${f.sort === 'createdAt:desc' ? 'selected' : ''}>Newest first</option>
            <option value="createdAt:asc" ${f.sort === 'createdAt:asc' ? 'selected' : ''}>Oldest first</option>
            <option value="severity:desc" ${f.sort === 'severity:desc' ? 'selected' : ''}>Highest severity</option>
            <option value="status:asc" ${f.sort === 'status:asc' ? 'selected' : ''}>Status</option>
          </select>
        </div>
        <div class="row" style="margin:0">
          <button class="btn s" type="submit">Apply</button>
          <button class="btn o s" type="button" data-act="clear-rep-filters">Clear</button>
        </div>
      </form>

      ${
        selectedCount
          ? `<div class="bulk-bar">
              <b>${selectedCount} selected</b>
              <select id="bulk-status" aria-label="Bulk status" style="width:auto">
                <option value="in_progress">In progress</option>
                <option value="resolved">Resolved</option>
                <option value="open">Open</option>
              </select>
              <input id="bulk-team" placeholder="Assigned team (optional)" style="width:190px">
              <button class="btn s" data-act="apply-bulk">Apply bulk update</button>
              <button class="btn o s" data-act="clear-bulk">Clear selection</button>
            </div>`
          : ''
      }

      <div class="card">
        ${
          items.length
            ? `<div class="tw"><table>
                <thead>
                  <tr>
                    <th><input type="checkbox" id="rep-all" aria-label="Select all visible reports" ${items.every((r) => state.selectedReportIds.has(r.id)) ? 'checked' : ''}></th>
                    <th>#</th><th>Time (IST)</th><th>Ward</th><th>Issue</th><th>Sev</th><th>Reporter</th><th>Team</th><th>Status</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  ${items
                    .map(
                      (r) => `<tr>
                        <td><input type="checkbox" data-rep-chk="${r.id}" aria-label="Select report ${r.id}" ${state.selectedReportIds.has(r.id) ? 'checked' : ''}></td>
                        <td>#${r.id}</td>
                        <td>${esc(fmtIst(r.createdAt))}</td>
                        <td>${esc(r.wardName)}</td>
                        <td>
                          <b>${esc(typeLabel(r.type))}</b>
                          ${r.photoUrl ? ' <span class="chip" style="padding:1px 6px;font-size:11px">Photo</span>' : ''}
                          <br><small style="color:var(--mute)">${esc(r.description)}</small>
                        </td>
                        <td>${'●'.repeat(r.severity)}</td>
                        <td>${esc(r.reporterName)}</td>
                        <td>${esc(r.assignedTo || '—')}</td>
                        <td>
                          <select data-rep-st="${r.id}" aria-label="Status of report ${r.id}" style="width:auto;padding:5px 8px">
                            <option value="open" ${r.status === 'open' ? 'selected' : ''}>Open</option>
                            <option value="in_progress" ${r.status === 'in_progress' ? 'selected' : ''}>In progress</option>
                            <option value="resolved" ${r.status === 'resolved' ? 'selected' : ''}>Resolved</option>
                          </select>
                        </td>
                        <td><button class="btn o s" data-rep-manage="${r.id}">Manage</button></td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : emptyBox('No reports match your current filters.')
        }
        ${pagerHtml(data?.pagination, 'admin-reports')}
      </div>
    `;
  }

  function openAdminReportModal(report, container) {
    const html = `
      <div class="row between">
        <span><b>${esc(typeLabel(report.type))}</b> · ${esc(report.wardName)} · By ${esc(report.reporterName)}</span>
        ${statusTag(report.status)}
      </div>
      <p>${esc(report.description)}</p>
      ${report.lat !== null && report.lng !== null ? `<p class="hint">GPS: ${report.lat}, ${report.lng}</p>` : ''}
      ${report.photoUrl ? `<img class="thumb" loading="lazy" decoding="async" src="${esc(resolveAssetUrl(report.photoUrl))}" alt="Citizen uploaded evidence">` : ''}
      <form id="adm-rep-edit" style="margin-top:14px">
        <input type="hidden" id="edit-rep-id" value="${report.id}">
        <label for="edit-rep-status">Status</label>
        <select id="edit-rep-status">
          <option value="open" ${report.status === 'open' ? 'selected' : ''}>Open</option>
          <option value="in_progress" ${report.status === 'in_progress' ? 'selected' : ''}>In progress</option>
          <option value="resolved" ${report.status === 'resolved' ? 'selected' : ''}>Resolved</option>
        </select>
        <label for="edit-rep-team">Assigned field team</label>
        <input id="edit-rep-team" value="${esc(report.assignedTo || '')}" placeholder="e.g. Drainage Rapid Team">
        <label for="edit-rep-note">Resolution / inspection note</label>
        <textarea id="edit-rep-note" placeholder="Visible to the citizen in their timeline…"></textarea>
        <button class="btn full">Save changes</button>
      </form>
      <h4 style="margin-top:16px">Status history</h4>
      <ul class="timeline">
        ${(report.statusHistory || [])
          .map(
            (h) => `<li>
              <div><b>${esc(statusLabel(h.newStatus))}</b> · <small style="color:var(--mute)">${esc(fmtIst(h.createdAt))}</small></div>
              <div class="hint" style="margin:2px 0 0">${esc(h.note || 'Updated')} (${esc(h.changedByName)})</div>
            </li>`,
          )
          .join('')}
      </ul>
    `;
    openModal(`Manage Report #${report.id}`, html, (body) => {
      $('#adm-rep-edit', body)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await apiRequest(`/admin/reports/${report.id}`, {
            method: 'PATCH',
            body: {
              status: $('#edit-rep-status', body).value,
              assignedTo: $('#edit-rep-team', body).value.trim() || null,
              note: $('#edit-rep-note', body).value.trim() || undefined,
            },
          });
          closeModal();
          toast(`Report #${report.id} updated`);
          await loadReports(container);
        } catch (err) {
          toast(err.message);
        }
      });
    });
  }

  // ---------------- 3. RISK MONITORING ----------------
  async function loadRiskMonitoring(container) {
    destroyRiskMap();
    container.innerHTML = `<h2>Risk monitoring &amp; simulation</h2><p class="sub">Live Open-Meteo rainfall telemetry, AI flood-risk factors, and demo simulation mode.</p>${loadingBox('Loading ward risk scores…')}`;
    try {
      const res = await apiRequest('/admin/wards/risk');
      state.wards = res.items || [];
      onSimulationChanged(Boolean(res.simulated));
      const maxRain = Math.max(40, ...state.wards.map((w) => Number(w.weather?.rainMm24h ?? 0)));
      updateThreeData({ wards: state.wards, rainMm: maxRain });
      renderRiskMonitoring(container, res);
      mountWardModel();
      const mapHost = $('[data-risk-map]', container);
      if (mapHost) {
        state.riskMap = createWardMap({
          root: mapHost,
          mode: 'admin',
          riskItems: state.wards,
          simulated: Boolean(res.simulated),
          markerFilters: state.repFilter,
          autoRefreshMs: 30000,
        });
      }
    } catch (err) {
      container.innerHTML = `<h2>Risk monitoring</h2>${errorBanner(err.message)}`;
    }
  }

  function renderRiskMonitoring(container, res) {
    const wards = res.items || [];
    container.innerHTML = `
      <div class="row between">
        <div>
          <h2>Risk monitoring</h2>
          <p class="sub" style="margin-bottom:4px">Combines Open-Meteo 48h forecast, past 24h rain, elevation, unresolved drain reports, and flood history.</p>
        </div>
        <button class="btn s" data-act="recompute-risk">Sync Open-Meteo &amp; recompute</button>
      </div>

      ${
        res.simulated
          ? `<div class="sim-banner" role="status">
              <span><strong>SIMULATED MODE:</strong> Active until ${esc(fmtIst(res.simulationExpiresAt))}. Real Open-Meteo weather_readings are untouched.</span>
              <button class="btn o s" data-act="stop-sim">Stop simulation</button>
            </div>`
          : ''
      }

      <div class="card" style="margin-bottom:14px">
        <div class="row between" style="margin-bottom:8px">
          <h3 style="margin:0">Simulation mode (demo only): <span id="sim-rv">${state.simRain}</span> mm / 24h</h3>
          <span class="chip ${res.simulated ? 'sim' : ''}">${res.simulated ? 'SIMULATED ACTIVE' : 'Live Open-Meteo'}</span>
        </div>
        <input type="range" id="sim-rain-slider" min="0" max="250" value="${state.simRain}" aria-label="Simulated 24h rainfall in millimetres">
        <div class="row" style="margin-top:10px;margin-bottom:0">
          <label for="sim-dur" style="margin:0">Duration</label>
          <select id="sim-dur">
            <option value="15" ${state.simDuration === 15 ? 'selected' : ''}>15 minutes</option>
            <option value="30" ${state.simDuration === 30 ? 'selected' : ''}>30 minutes</option>
            <option value="60" ${state.simDuration === 60 ? 'selected' : ''}>60 minutes</option>
          </select>
          <button class="btn warn s" data-act="start-sim">Start simulation</button>
          ${res.simulated ? '<button class="btn o s" data-act="stop-sim">Exit simulation</button>' : ''}
        </div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="row between" style="margin-bottom:6px">
          <h3 style="margin:0">Verified MCC ward map</h3>
          <span class="chip">60 KGIS wards · OSM tiles</span>
        </div>
        <p class="hint" style="margin-top:0">Boundary polygons are the official KGIS export. Flood colours are model output; markers show complaint category, status, and severity only.</p>
        <div data-risk-map></div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <h3>Ward flood risk in 3D</h3>
        <div class="m3d" id="m3d" role="img" aria-label="3D model of ward flood risk."></div>
        <small style="color:var(--mute)">Drag the rainfall slider to preview water level, or click Start simulation to apply across all portals.</small>
      </div>

      <div class="card">
        <h3>All 60 verified MCC wards</h3>
        <div class="tw"><table>
          <thead>
            <tr><th>Ward</th><th>Elev (m)</th><th>24h / 1h rain</th><th>Open drains</th><th>Score</th><th>Status</th><th></th></tr>
          </thead>
          <tbody>
            ${wards
              .map(
                (w) => `<tr>
                  <td><b>${esc(w.wardName)}</b><br><small style="color:var(--mute)">${esc(w.why)}</small></td>
                  <td>${w.elevationM}</td>
                  <td>${Number(w.weather?.rainMm24h ?? 0).toFixed(1)} mm / ${Number(w.weather?.rainMmNext1h ?? 0).toFixed(1)} mm/h</td>
                  <td>${w.openDrainReports}</td>
                  <td style="min-width:130px">
                    <div class="bar"><i style="width:${w.score}%;background:${levelColor(w.score)}"></i></div>
                    <small style="color:${levelColor(w.score)}">${esc(levelLabel(w.level))} · ${w.score}/100</small>
                  </td>
                  <td>
                    ${w.simulated ? '<span class="chip sim">SIMULATED</span>' : w.stale ? '<span class="chip stale">Stale</span>' : '<span class="chip">Live</span>'}
                  </td>
                  <td><button class="btn o s" data-ward-factors="${w.wardId}">Factors</button></td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table></div>
      </div>
    `;
  }

  // ---------------- 4. ALERTS ----------------
  async function loadAlerts(container) {
    container.innerHTML = `<h2>Alerts</h2><p class="sub">Issue manual advisories and review AI auto-alerts.</p>${loadingBox('Loading alerts…')}`;
    try {
      await ensureWards();
      state.alertsData = await apiRequest('/alerts?limit=30');
      renderAlerts(container);
    } catch (err) {
      container.innerHTML = `<h2>Alerts</h2>${errorBanner(err.message)}`;
    }
  }

  function renderAlerts(container) {
    const items = state.alertsData?.items || [];
    container.innerHTML = `
      <h2>Alerts</h2>
      <p class="sub">Manual alerts notify citizens of the selected ward immediately (in-app &amp; configured email/SMS).</p>
      <div class="grid g2">
        <form class="card" id="alf">
          <h3>Issue a manual alert</h3>
          <label for="aw">Target ward</label>
          <select id="aw">
            <option value="">All wards</option>
            ${state.wards.map((w) => `<option value="${w.wardId}">${esc(w.wardName)}</option>`).join('')}
          </select>
          <label for="al">Alert level</label>
          <select id="al">
            <option value="low">Low</option>
            <option value="moderate">Moderate</option>
            <option value="high" selected>High</option>
            <option value="severe">Severe</option>
          </select>
          <label for="aexp">Expires after (hours, optional)</label>
          <input id="aexp" type="number" min="1" max="720" value="12">
          <label for="am">Message</label>
          <textarea id="am" required minlength="5" placeholder="Clear guidance for ward residents…"></textarea>
          <button class="btn full">Send alert</button>
        </form>

        <div class="card">
          <h3>Active &amp; recent alerts</h3>
          ${
            items.length
              ? items
                  .map(
                    (a) => `<div class="alert" style="--c:${levelColor(a.level)}">
                      <div class="row between" style="margin-bottom:4px">
                        <b>${esc(levelLabel(a.level))} · ${esc(a.wardName)}</b>
                        <span class="chip ${a.source === 'ai_auto' ? 'a' : ''}">${a.source === 'ai_auto' ? 'AI Auto' : 'Manual'}</span>
                      </div>
                      <div>${esc(a.message)}</div>
                      <small>${esc(fmtIst(a.createdAt))} by ${esc(a.createdBy)}${a.expiresAt ? ` · Expires ${esc(fmtIst(a.expiresAt))}` : ''}</small>
                    </div>`,
                  )
                  .join('')
              : emptyBox('No active alerts.')
          }
        </div>
      </div>
    `;
  }

  // ---------------- 5. DAILY ACTIVITY ----------------
  async function loadActivity(container) {
    container.innerHTML = `<h2>Daily activity log</h2><p class="sub">Complete audit trail across logins, reports, status updates, alerts, simulations, and exports.</p>${loadingBox('Loading audit log…')}`;
    try {
      const f = state.actFilter;
      const params = new URLSearchParams({ page: String(f.page), limit: '20' });
      if (f.date && !f.from && !f.to) params.set('date', f.date);
      if (f.from) params.set('from', f.from);
      if (f.to) params.set('to', f.to);
      if (f.userId) params.set('userId', f.userId);
      if (f.user) params.set('user', f.user);
      if (f.role) params.set('role', f.role);
      if (f.action) params.set('action', f.action);
      if (f.entity) params.set('entity', f.entity);
      if (f.q) params.set('q', f.q);

      const sumDate = f.date || todayIstYmd();
      const [actRes, sumRes] = await Promise.all([
        apiRequest(`/admin/activity?${params.toString()}`),
        apiRequest(`/admin/activity/summary?date=${encodeURIComponent(sumDate)}`),
      ]);
      state.activityData = actRes;
      state.activitySummary = sumRes;
      renderActivity(container);
    } catch (err) {
      container.innerHTML = `<h2>Daily activity log</h2>${errorBanner(err.message)}`;
    }
  }

  function renderActivity(container) {
    const f = state.actFilter;
    const data = state.activityData;
    const sum = state.activitySummary;
    const items = data?.items || [];

    container.innerHTML = `
      <h2>Daily activity log</h2>
      <p class="sub">Newest-first audit stream in Asia/Kolkata timezone.</p>

      ${
        sum
          ? `<div class="card" style="margin-bottom:14px">
              <div class="row between" style="margin-bottom:8px">
                <h3 style="margin:0">Activity summary for ${esc(sum.date)} (IST)</h3>
                <span class="chip">${sum.total} total events</span>
              </div>
              <div class="chips-wrap" style="margin-bottom:8px">
                ${(sum.byRole || []).map((r) => `<span class="chip ${r.role === 'ADMIN' ? 'a' : ''}">${esc(r.role)}: ${r.count}</span>`).join('')}
              </div>
              <div class="chips-wrap">
                ${(sum.byAction || []).map((a) => `<span class="chip" style="color:var(--fg)">${esc(a.action)}: ${a.count}</span>`).join('') || '<span class="hint">No events recorded on this date.</span>'}
              </div>
            </div>`
          : ''
      }

      <form class="card filters-grid" id="act-filter-form" style="margin-bottom:14px">
        <div>
          <label for="af-date">Single Date (IST)</label>
          <input id="af-date" type="date" value="${esc(f.date)}">
        </div>
        <div>
          <label for="af-from">From Date</label>
          <input id="af-from" type="date" value="${esc(f.from)}">
        </div>
        <div>
          <label for="af-to">To Date</label>
          <input id="af-to" type="date" value="${esc(f.to)}">
        </div>
        <div>
          <label for="af-uid">User ID</label>
          <input id="af-uid" type="number" min="1" value="${esc(f.userId)}" placeholder="e.g. 2">
        </div>
        <div>
          <label for="af-user">Username / Email</label>
          <input id="af-user" value="${esc(f.user)}" placeholder="e.g. Asha">
        </div>
        <div>
          <label for="af-role">Role</label>
          <select id="af-role">
            <option value="">All roles</option>
            <option value="ADMIN" ${f.role === 'ADMIN' ? 'selected' : ''}>ADMIN</option>
            <option value="CITIZEN" ${f.role === 'CITIZEN' ? 'selected' : ''}>CITIZEN</option>
            <option value="SYSTEM" ${f.role === 'SYSTEM' ? 'selected' : ''}>SYSTEM</option>
            <option value="ANONYMOUS" ${f.role === 'ANONYMOUS' ? 'selected' : ''}>ANONYMOUS</option>
          </select>
        </div>
        <div>
          <label for="af-action">Action</label>
          <input id="af-action" value="${esc(f.action)}" placeholder="e.g. REPORT_CREATED">
        </div>
        <div>
          <label for="af-entity">Entity</label>
          <select id="af-entity">
            <option value="">All entities</option>
            <option value="report" ${f.entity === 'report' ? 'selected' : ''}>report</option>
            <option value="user" ${f.entity === 'user' ? 'selected' : ''}>user</option>
            <option value="alert" ${f.entity === 'alert' ? 'selected' : ''}>alert</option>
            <option value="simulation" ${f.entity === 'simulation' ? 'selected' : ''}>simulation</option>
            <option value="weekly_report" ${f.entity === 'weekly_report' ? 'selected' : ''}>weekly_report</option>
            <option value="risk_score" ${f.entity === 'risk_score' ? 'selected' : ''}>risk_score</option>
          </select>
        </div>
        <div>
          <label for="af-q">Search</label>
          <input id="af-q" value="${esc(f.q)}" placeholder="Search action, entity, user…">
        </div>
        <div class="row" style="margin:0">
          <button class="btn s" type="submit">Filter</button>
          <button class="btn o s" type="button" data-act="clear-act-filters">Clear filters</button>
        </div>
      </form>

      <div class="card">
        ${
          items.length
            ? `<div class="tw"><table>
                <thead><tr><th>Date &amp; Time (IST)</th><th>User</th><th>Role</th><th>Action</th><th>Entity</th><th>Description</th></tr></thead>
                <tbody>
                  ${items
                    .map(
                      (i) => `<tr>
                        <td style="white-space:nowrap">${esc(fmtIst(i.createdAt))}</td>
                        <td>${esc(i.userName)}${i.userId ? ` <small style="color:var(--mute)">(#${i.userId})</small>` : ''}</td>
                        <td><span class="chip ${i.role === 'ADMIN' ? 'a' : ''}">${esc(i.role)}</span></td>
                        <td><code>${esc(i.action)}</code></td>
                        <td>${esc(i.entity)}${i.entityId ? ` #${esc(i.entityId)}` : ''}</td>
                        <td>${esc(i.sentence)}</td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : emptyBox('No audit log entries match these filters.')
        }
        ${pagerHtml(data?.pagination, 'admin-activity')}
      </div>
    `;
  }

  // ---------------- 6. WEEKLY REPORTS ----------------
  async function loadWeekly(container) {
    container.innerHTML = `<h2>Weekly reports</h2><p class="sub">Monday–Sunday Asia/Kolkata operational &amp; flood-risk analytics with CSV &amp; PDF exports.</p>${loadingBox('Loading weekly report…')}`;
    try {
      const q = state.selectedWeek ? `?week=${encodeURIComponent(state.selectedWeek)}` : '';
      let data = await apiRequest(`/admin/reports/weekly${q}`);
      if (!data.current) {
        await apiRequest('/admin/reports/weekly/generate', {
          method: 'POST',
          body: { emailAdmins: false },
        });
        data = await apiRequest('/admin/reports/weekly');
      }
      state.weeklyData = data;
      renderWeekly(container);
    } catch (err) {
      container.innerHTML = `<h2>Weekly reports</h2>${errorBanner(err.message)}`;
    }
  }

  function renderWeekly(container) {
    const data = state.weeklyData;
    const current = data?.current;
    const s = current?.summaryJson;
    if (!current || !s) {
      container.innerHTML = `<h2>Weekly reports</h2>${emptyBox('No weekly reports generated yet.')}<button class="btn s" data-act="gen-weekly">Generate weekly report</button>`;
      return;
    }

    const t = s.totals || {};
    const pending = (t.openInWindow ?? 0) + (t.inProgressInWindow ?? 0);
    const maxType = Math.max(1, ...(s.byType || []).map((x) => x.count));

    container.innerHTML = `
      <div class="row between">
        <div>
          <h2>Weekly reports</h2>
          <p class="sub" style="margin-bottom:8px">${esc(s.weekStart)} to ${esc(s.weekEnd)} (${esc(s.timezone || 'Asia/Kolkata')}) · Generated ${esc(fmtIst(current.generatedAt))}</p>
        </div>
        <div class="row" style="margin:0">
          <button class="btn o s" data-act="export-csv" data-wk-id="${current.id}" ${state.downloadingFormat ? 'disabled' : ''}>
            ${state.downloadingFormat === 'csv' ? 'Downloading CSV…' : 'Export CSV'}
          </button>
          <button class="btn s" data-act="export-pdf" data-wk-id="${current.id}" ${state.downloadingFormat ? 'disabled' : ''}>
            ${state.downloadingFormat === 'pdf' ? 'Downloading PDF…' : 'Export PDF'}
          </button>
        </div>
      </div>

      <div class="card row between" style="margin-bottom:14px">
        <div class="row" style="margin:0">
          <label for="wk-date" style="margin:0">Select week containing date</label>
          <input id="wk-date" type="date" value="${esc(state.selectedWeek || s.weekStart)}">
          <button class="btn o s" data-act="load-week">Load week</button>
          ${
            (data.items || []).length > 1
              ? `<select id="wk-history" aria-label="Saved weekly reports">
                  ${data.items.map((r) => `<option value="${esc(r.summaryJson?.weekStart || '')}" ${r.id === current.id ? 'selected' : ''}>#${r.id}: ${esc(r.summaryJson?.weekStart)} (${esc(fmtIst(r.generatedAt))})</option>`).join('')}
                </select>`
              : ''
          }
        </div>
        <div class="row" style="margin:0">
          <label style="display:flex;align-items:center;gap:6px;margin:0"><input type="checkbox" id="wk-email"> Email admins</label>
          <button class="btn s" data-act="gen-weekly">Generate weekly report</button>
        </div>
      </div>

      <div class="grid g4">
        <div class="card kpi"><small>Total new reports</small><b>${t.newReports ?? 0}</b></div>
        <div class="card kpi"><small>Resolved reports</small><b style="color:var(--teal)">${t.resolvedReports ?? 0}</b></div>
        <div class="card kpi"><small>Pending (open + active)</small><b style="color:var(--amb)">${pending}</b></div>
        <div class="card kpi"><small>Resolution rate</small><b>${t.resolutionRatePct ?? 0}%</b></div>
        <div class="card kpi"><small>Avg fix time</small><b>${t.avgFixTimeHours ?? 0} h</b></div>
        <div class="card kpi"><small>Alerts sent</small><b style="color:var(--org)">${t.alertsSent ?? 0}</b><div class="kpi-sub">Manual: ${t.manualAlerts ?? 0} · AI: ${t.aiAutoAlerts ?? 0}</div></div>
        <div class="card kpi"><small>Logged audit actions</small><b>${t.loggedActions ?? 0}</b></div>
      </div>

      <div class="grid g2" style="margin-top:14px">
        <div class="card">
          <h3>Daily new vs resolved</h3>
          <div class="leg">
            <span><i style="background:var(--blue)"></i>New</span>
            <span><i style="background:var(--teal)"></i>Resolved</span>
          </div>
          ${svgGroupedBars((s.daily || []).map((d) => d.label), [{ v: (s.daily || []).map((d) => d.newReports), c: '#60a5fa' }, { v: (s.daily || []).map((d) => d.resolvedReports), c: '#2dd4bf' }])}
        </div>

        <div class="card">
          <h3>Issue-type distribution</h3>
          ${(s.byType || [])
            .map(
              (x) => `<div style="margin-bottom:10px">
                <div class="row between" style="margin:0 0 4px"><span>${esc(x.label)}</span><b>${x.count}</b></div>
                <div class="bar"><i style="width:${Math.round((x.count / maxType) * 100)}%;background:var(--blue)"></i></div>
              </div>`,
            )
            .join('')}
        </div>

        <div class="card">
          <h3>Top wards &amp; peak flood risk</h3>
          ${(s.topWards || [])
            .slice(0, 5)
            .map(
              (w, idx) => `<div class="row between" style="margin:0 0 8px">
                <span>${idx + 1}. ${esc(w.wardName)}</span>
                <b>${w.count} reports</b>
              </div>`,
            )
            .join('')}
          <div class="alert" style="--c:${levelColor(s.peakRisk?.score ?? 0)};margin-top:12px;margin-bottom:0">
            <b>Peak flood risk: ${esc(s.peakRisk?.wardName || 'N/A')}</b><br>
            Score: <b>${s.peakRisk?.score ?? 0}/100</b> (${esc(levelLabel(s.peakRisk?.level || 'low'))})
            ${s.peakRisk?.computedAt ? `<br><small>Recorded ${esc(fmtIst(s.peakRisk.computedAt))}</small>` : ''}
          </div>
        </div>

        <div class="card">
          <h3>Weekly summary</h3>
          <p id="wk-sum-txt" style="margin-top:0;color:var(--mute)">${esc(s.summaryText)}</p>
          <button class="btn s" data-act="copy-wk-sum">Copy summary</button>
        </div>
      </div>
    `;
  }

  // ---------------- 7. CITIZENS & USERS ----------------
  async function loadUsers(container) {
    container.innerHTML = `<h2>Citizens &amp; users</h2><p class="sub">Manage citizen and administrator accounts, status, and lockouts.</p>${loadingBox('Loading accounts…')}`;
    try {
      await ensureWards();
      const f = state.userFilter;
      const params = new URLSearchParams({ page: String(f.page), limit: '20' });
      if (f.role) params.set('role', f.role);
      if (f.isActive) params.set('isActive', f.isActive);
      if (f.q) params.set('q', f.q);
      state.usersData = await apiRequest(`/admin/users?${params.toString()}`);
      renderUsers(container);
    } catch (err) {
      container.innerHTML = `<h2>Citizens &amp; users</h2>${errorBanner(err.message)}`;
    }
  }

  function renderUsers(container) {
    const f = state.userFilter;
    const items = state.usersData?.items || [];
    container.innerHTML = `
      <div class="row between">
        <div>
          <h2>Citizens &amp; users</h2>
          <p class="sub" style="margin-bottom:8px">Create admin or citizen accounts, disable compromised users, unlock, or reset passwords.</p>
        </div>
        <button class="btn s" data-act="new-user">+ Create user</button>
      </div>

      <form class="card filters-grid" id="usr-filter-form" style="margin-bottom:14px">
        <div><label for="uf-q">Search</label><input id="uf-q" value="${esc(f.q)}" placeholder="Name or email…"></div>
        <div>
          <label for="uf-role">Role</label>
          <select id="uf-role">
            <option value="">All roles</option>
            <option value="CITIZEN" ${f.role === 'CITIZEN' ? 'selected' : ''}>CITIZEN</option>
            <option value="ADMIN" ${f.role === 'ADMIN' ? 'selected' : ''}>ADMIN</option>
          </select>
        </div>
        <div>
          <label for="uf-act">Status</label>
          <select id="uf-act">
            <option value="">All</option>
            <option value="true" ${f.isActive === 'true' ? 'selected' : ''}>Active</option>
            <option value="false" ${f.isActive === 'false' ? 'selected' : ''}>Disabled</option>
          </select>
        </div>
        <div class="row" style="margin:0">
          <button class="btn s" type="submit">Apply</button>
          <button class="btn o s" type="button" data-act="clear-usr-filters">Clear</button>
        </div>
      </form>

      <div class="card">
        ${
          items.length
            ? `<div class="tw"><table>
                <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Ward</th><th>Status</th><th>Last login (IST)</th><th>Actions</th></tr></thead>
                <tbody>
                  ${items
                    .map(
                      (u) => `<tr>
                        <td><b>${esc(u.name)}</b></td>
                        <td>${esc(u.email)}</td>
                        <td><span class="chip ${u.role === 'ADMIN' ? 'a' : ''}">${esc(u.role)}</span></td>
                        <td>${esc(u.ward?.name || '—')}</td>
                        <td>${u.isActive ? '<span class="chip">Active</span>' : '<span class="chip stale">Disabled</span>'}</td>
                        <td>${esc(fmtIst(u.lastLoginAt))}</td>
                        <td class="row" style="margin:0;gap:6px">
                          <button class="btn o s" data-usr-toggle="${u.id}" data-usr-active="${u.isActive}">${u.isActive ? 'Disable' : 'Enable'}</button>
                          <button class="btn o s" data-usr-role="${u.id}" data-cur-role="${u.role}">Make ${u.role === 'ADMIN' ? 'Citizen' : 'Admin'}</button>
                          <button class="btn o s" data-usr-pw="${u.id}" data-usr-name="${esc(u.name)}">Reset PW</button>
                        </td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : emptyBox('No users found.')
        }
        ${pagerHtml(state.usersData?.pagination, 'admin-users')}
      </div>
    `;
  }

  // ---------------- 8. SETTINGS ----------------
  async function loadSettings(container) {
    container.innerHTML = `<h2>Settings &amp; system health</h2><p class="sub">Runtime configuration, AI model status, and OpenAPI documentation.</p>${loadingBox('Loading system settings…')}`;
    try {
      state.settings = await apiRequest('/admin/settings');
      const s = state.settings;
      container.innerHTML = `
        <h2>Settings &amp; system health</h2>
        <p class="sub">Environment-configured runtime behavior (secrets remain server-side only).</p>
        <div class="grid g2">
          <div class="card">
            <h3>AI &amp; Weather Pipeline</h3>
            <p>Configured Risk Model: <b>${esc(s.riskModel)}</b>${s.riskModelUrlConfigured ? ' (external ML URL configured)' : ''}</p>
            <p>Active Risk Model: <b>${esc(s.activeRiskModel || s.riskModel)}</b></p>
            <p>Weather stale threshold: <b>${s.weatherStaleMinutes} minutes</b></p>
            <p>Scheduled Cron Jobs: <b>${s.cronEnabled ? 'Enabled (30m weather, 02:30 IST cleanup, Mon 06:00 IST report)' : 'Disabled'}</b></p>
            <p>Simulation Mode: <b>${s.simulation?.active ? `Active (${s.simulation.rainMm24h} mm until ${esc(fmtIst(s.simulation.activeUntil))})` : 'Inactive'}</b></p>
            <div class="row" style="margin-top:12px;margin-bottom:0">
              <button class="btn s" data-act="recompute-risk">Run Weather &amp; Risk Sync Now</button>
              <button class="btn o s" data-tab="wards">Open Risk Monitoring</button>
            </div>
          </div>
          <div class="card">
            <h3>Notifications, Storage &amp; API Docs</h3>
            <p>Email (Nodemailer): <b>${s.emailEnabled ? 'Enabled' : 'Disabled (ENABLE_EMAIL=false)'}</b></p>
            <p>SMS/WhatsApp (Twilio): <b>${s.twilioEnabled ? 'Enabled' : 'Disabled (ENABLE_TWILIO=false)'}</b></p>
            <p>Photo Storage Driver: <b>${esc(s.storageDriver)}</b></p>
            <p>Operational Timezone: <b>${esc(s.timezone)}</b></p>
            <div class="row" style="margin-top:12px;margin-bottom:0">
              <a class="btn o s" href="/api/docs" target="_blank" rel="noopener">Open Swagger / OpenAPI Docs</a>
            </div>
          </div>
        </div>
      `;
    } catch (err) {
      container.innerHTML = `<h2>Settings</h2>${errorBanner(err.message)}`;
    }
  }

  async function render(container) {
    if (state.tab !== 'home') stopOverviewAutoRefresh();
    if (state.tab === 'home') return loadOverview(container);
    if (state.tab === 'reports') return loadReports(container);
    if (state.tab === 'wards') return loadRiskMonitoring(container);
    if (state.tab === 'alerts') return loadAlerts(container);
    if (state.tab === 'log') return loadActivity(container);
    if (state.tab === 'week') return loadWeekly(container);
    if (state.tab === 'users') return loadUsers(container);
    return loadSettings(container);
  }

  async function handleSubmit(form, container) {
    if (form.id === 'rep-filter-form') {
      state.repFilter = {
        ...state.repFilter,
        q: $('#rf-q', form).value.trim(),
        status: $('#rf-st', form).value,
        wardId: $('#rf-wd', form).value,
        type: $('#rf-ty', form).value,
        severity: $('#rf-sev', form).value,
        from: $('#rf-from', form).value,
        to: $('#rf-to', form).value,
        sort: $('#rf-sort', form).value,
        page: 1,
      };
      await loadReports(container);
      return true;
    }

    if (form.id === 'act-filter-form') {
      state.actFilter = {
        date: $('#af-date', form).value,
        from: $('#af-from', form).value,
        to: $('#af-to', form).value,
        userId: $('#af-uid', form).value.trim(),
        user: $('#af-user', form).value.trim(),
        role: $('#af-role', form).value,
        action: $('#af-action', form).value.trim(),
        entity: $('#af-entity', form).value,
        q: $('#af-q', form).value.trim(),
        page: 1,
      };
      await loadActivity(container);
      return true;
    }

    if (form.id === 'usr-filter-form') {
      state.userFilter = {
        q: $('#uf-q', form).value.trim(),
        role: $('#uf-role', form).value,
        isActive: $('#uf-act', form).value,
        page: 1,
      };
      await loadUsers(container);
      return true;
    }

    if (form.id === 'alf') {
      const wardVal = $('#aw', form).value;
      const expVal = $('#aexp', form).value;
      try {
        await apiRequest('/admin/alerts', {
          method: 'POST',
          body: {
            wardId: wardVal ? Number(wardVal) : null,
            level: $('#al', form).value,
            message: $('#am', form).value.trim(),
            expiresInHours: expVal ? Number(expVal) : undefined,
          },
        });
        toast('Alert issued and citizens notified');
        await loadAlerts(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    return false;
  }

  async function handleChange(target, container) {
    if (target.id === 'rep-all') {
      const checked = target.checked;
      for (const r of state.reportsData?.items || []) {
        if (checked) state.selectedReportIds.add(r.id);
        else state.selectedReportIds.delete(r.id);
      }
      renderReports(container);
      return true;
    }
    if (target.dataset.repChk) {
      const id = Number(target.dataset.repChk);
      if (target.checked) state.selectedReportIds.add(id);
      else state.selectedReportIds.delete(id);
      renderReports(container);
      return true;
    }
    if (target.dataset.repSt) {
      const id = Number(target.dataset.repSt);
      try {
        await apiRequest(`/admin/reports/${id}`, {
          method: 'PATCH',
          body: { status: target.value },
        });
        toast(`Report #${id} marked ${statusLabel(target.value)}`);
        await loadReports(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if (target.id === 'sim-dur') {
      state.simDuration = Number(target.value);
      return true;
    }
    if (target.id === 'wk-history') {
      state.selectedWeek = target.value;
      await loadWeekly(container);
      return true;
    }
    return false;
  }

  function handleInput(target) {
    if (target.id === 'sim-rain-slider') {
      state.simRain = Number(target.value);
      const lbl = $('#sim-rv');
      if (lbl) lbl.textContent = String(state.simRain);
      updateThreeData({ rainMm: state.simRain });
      return true;
    }
    return false;
  }

  async function handleClick(btn, container) {
    const act = btn.dataset.act;

    if (act === 'retry') {
      await render(container);
      return true;
    }
    if (act === 'refresh-overview') {
      await loadOverview(container);
      toast('Dashboard refreshed');
      return true;
    }
    if (act === 'clear-rep-filters') {
      state.repFilter = { status: '', wardId: '', type: '', severity: '', q: '', from: '', to: '', sort: 'createdAt:desc', page: 1 };
      await loadReports(container);
      return true;
    }
    if (act === 'clear-bulk') {
      state.selectedReportIds.clear();
      renderReports(container);
      return true;
    }
    if (act === 'apply-bulk') {
      const ids = [...state.selectedReportIds];
      if (!ids.length) return true;
      try {
        await apiRequest('/admin/reports/bulk', {
          method: 'PATCH',
          body: {
            ids,
            status: $('#bulk-status')?.value || 'in_progress',
            assignedTo: $('#bulk-team')?.value.trim() || undefined,
          },
        });
        state.selectedReportIds.clear();
        toast(`Updated ${ids.length} reports`);
        await loadReports(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if (btn.dataset.repManage) {
      const id = Number(btn.dataset.repManage);
      const rep = (state.reportsData?.items || []).find((r) => r.id === id);
      if (rep) openAdminReportModal(rep, container);
      return true;
    }
    if (act === 'recompute-risk') {
      btn.disabled = true;
      toast('Syncing Open-Meteo weather & recomputing risk…');
      try {
        await apiRequest('/admin/risk/recompute', { method: 'POST', body: { fetchWeather: true } });
        toast('Risk scores updated from Open-Meteo');
        await render(container);
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
      return true;
    }
    if (act === 'start-sim') {
      try {
        await apiRequest('/admin/simulation', {
          method: 'POST',
          body: { rain_mm_24h: state.simRain, duration_minutes: state.simDuration },
        });
        onSimulationChanged(true);
        toast(`Simulation started (${state.simRain} mm / 24h)`);
        await loadRiskMonitoring(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if (act === 'stop-sim') {
      try {
        await apiRequest('/admin/simulation', { method: 'DELETE' });
        onSimulationChanged(false);
        toast('Simulation stopped; live telemetry restored');
        await render(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if (btn.dataset.wardFactors) {
      const wid = Number(btn.dataset.wardFactors);
      const w = state.wards.find((x) => x.wardId === wid);
      if (w) {
        const html = `
          <p>${esc(w.why)}</p>
          ${(w.factors || [])
            .map(
              (f) => `<div class="factor-row">
                <div class="factor-head">
                  <span>${esc(f.label)} (${esc(f.value)} ${esc(f.unit)}) · weight ${Math.round(f.weight * 100)}%</span>
                  <b>+${f.contribution} / ${f.maxPoints}</b>
                </div>
                <div class="bar"><i style="width:${Math.round((f.contribution / Math.max(1, f.maxPoints)) * 100)}%;background:${levelColor(w.score)}"></i></div>
              </div>`,
            )
            .join('') || emptyBox('No detailed factors stored for this score.')}
        `;
        openModal(`${w.wardName} — Risk Breakdown (${w.score}/100)`, html);
      }
      return true;
    }
    if (act === 'clear-act-filters') {
      state.actFilter = { date: todayIstYmd(), from: '', to: '', userId: '', user: '', role: '', action: '', entity: '', q: '', page: 1 };
      await loadActivity(container);
      return true;
    }
    if (act === 'load-week') {
      state.selectedWeek = $('#wk-date')?.value || '';
      await loadWeekly(container);
      return true;
    }
    if (act === 'gen-weekly') {
      btn.disabled = true;
      try {
        const week = $('#wk-date')?.value || undefined;
        const emailAdmins = Boolean($('#wk-email')?.checked);
        const res = await apiRequest('/admin/reports/weekly/generate', {
          method: 'POST',
          body: { week, emailAdmins },
        });
        state.selectedWeek = res.summary.weekStart;
        toast('Weekly report generated');
        await loadWeekly(container);
      } catch (err) {
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
      return true;
    }
    if (act === 'export-csv' || act === 'export-pdf') {
      const id = btn.dataset.wkId;
      const fmt = act === 'export-csv' ? 'csv' : 'pdf';
      state.downloadingFormat = fmt;
      renderWeekly(container);
      try {
        await downloadExport(`/admin/reports/weekly/${id}/export?format=${fmt}`, `civicpulse-weekly-${id}.${fmt}`);
        toast(`Downloaded ${fmt.toUpperCase()} report`);
      } catch (err) {
        toast(err.message || `Failed to export ${fmt.toUpperCase()}`);
      } finally {
        state.downloadingFormat = '';
        renderWeekly(container);
      }
      return true;
    }
    if (act === 'copy-wk-sum') {
      const txt = $('#wk-sum-txt')?.textContent || '';
      navigator.clipboard?.writeText(txt).then(() => toast('Summary copied'), () => toast('Select text to copy'));
      return true;
    }
    if (act === 'clear-usr-filters') {
      state.userFilter = { role: '', isActive: '', q: '', page: 1 };
      await loadUsers(container);
      return true;
    }
    if (act === 'new-user') {
      const html = `
        <form id="adm-new-usr">
          <label for="nu-name">Full name</label><input id="nu-name" required minlength="2">
          <label for="nu-email">Email</label><input id="nu-email" type="email" required>
          <label for="nu-pw">Temporary password</label><input id="nu-pw" type="password" required minlength="8" placeholder="Min 8 chars, upper, lower, digit">
          <label for="nu-role">Role</label>
          <select id="nu-role"><option value="CITIZEN">CITIZEN</option><option value="ADMIN">ADMIN</option></select>
          <label for="nu-ward">Ward</label>
          <select id="nu-ward">
            <option value="">None</option>
            ${state.wards.map((w) => `<option value="${w.wardId}">${esc(w.wardName)}</option>`).join('')}
          </select>
          <div id="nu-err" class="err"></div>
          <button class="btn full">Create user</button>
        </form>
      `;
      openModal('Create User Account', html, (body) => {
        $('#adm-new-usr', body)?.addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            const wv = $('#nu-ward', body).value;
            await apiRequest('/admin/users', {
              method: 'POST',
              body: {
                name: $('#nu-name', body).value.trim(),
                email: $('#nu-email', body).value.trim(),
                password: $('#nu-pw', body).value,
                role: $('#nu-role', body).value,
                wardId: wv ? Number(wv) : null,
              },
            });
            closeModal();
            toast('User created');
            await loadUsers(container);
          } catch (err) {
            $('#nu-err', body).textContent = err.message;
          }
        });
      });
      return true;
    }
    if (btn.dataset.usrToggle) {
      const id = Number(btn.dataset.usrToggle);
      const curActive = btn.dataset.usrActive === 'true';
      try {
        await apiRequest(`/admin/users/${id}`, {
          method: 'PATCH',
          body: { isActive: !curActive },
        });
        toast(`Account ${curActive ? 'disabled' : 'enabled'}`);
        await loadUsers(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if (btn.dataset.usrRole) {
      const id = Number(btn.dataset.usrRole);
      const nextRole = btn.dataset.curRole === 'ADMIN' ? 'CITIZEN' : 'ADMIN';
      try {
        await apiRequest(`/admin/users/${id}`, { method: 'PATCH', body: { role: nextRole } });
        toast(`Role updated to ${nextRole}`);
        await loadUsers(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if (btn.dataset.usrPw) {
      const id = Number(btn.dataset.usrPw);
      const name = btn.dataset.usrName;
      openModal(
        `Reset Password — ${name}`,
        `<form id="adm-rst-pw">
          <label for="rp-pw">New password (min 8 chars, upper, lower, digit)</label>
          <input id="rp-pw" type="password" required minlength="8">
          <div id="rp-err" class="err"></div>
          <button class="btn full">Reset password</button>
        </form>`,
        (body) => {
          $('#adm-rst-pw', body)?.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              await apiRequest(`/admin/users/${id}`, {
                method: 'PATCH',
                body: { newPassword: $('#rp-pw', body).value },
              });
              closeModal();
              toast('Password reset');
            } catch (err) {
              $('#rp-err', body).textContent = err.message;
            }
          });
        },
      );
      return true;
    }
    if (btn.dataset.pager === 'admin-reports') {
      state.repFilter.page = Number(btn.dataset.page);
      await loadReports(container);
      return true;
    }
    if (btn.dataset.pager === 'admin-activity') {
      state.actFilter.page = Number(btn.dataset.page);
      await loadActivity(container);
      return true;
    }
    if (btn.dataset.pager === 'admin-users') {
      state.userFilter.page = Number(btn.dataset.page);
      await loadUsers(container);
      return true;
    }
    return false;
  }

  return {
    getNavItems: () => [
      ['home', 'Dashboard'],
      ['reports', 'Reports'],
      ['wards', 'Risk Monitoring'],
      ['alerts', 'Alerts'],
      ['log', 'Daily Activity'],
      ['week', 'Weekly Reports'],
      ['users', 'Citizens & Users'],
      ['settings', 'Settings'],
    ],
    getTab: () => state.tab,
    setTab: (t) => {
      if (t !== 'home') stopOverviewAutoRefresh();
      state.tab = t;
    },
    render,
    handleSubmit,
    handleChange,
    handleInput,
    handleClick,
    cleanup: () => {
      stopOverviewAutoRefresh();
      disposeWardModel();
      destroyRiskMap();
    },
  };
}
