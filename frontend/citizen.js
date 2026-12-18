import { apiRequest, resolveAssetUrl } from './api.js';
import { createWardMap } from './map.js';
import { disposeWardModel, mountWardModel, updateThreeData } from './three-bg.js';
import {
  $,
  emptyBox,
  errorBanner,
  esc,
  fmtIst,
  levelColor,
  levelLabel,
  loadingBox,
  openModal,
  pagerHtml,
  riskTag,
  statusTag,
  svgGroupedBars,
  toast,
  typeLabel,
} from './ui.js';

const TIPS = {
  low: 'No action needed. Keep bins covered and away from stormwater grates.',
  moderate: 'Clear leaves near drains outside your home and keep mobile phones charged.',
  high: 'Move vehicles and valuables to higher ground. Avoid flooded underpasses.',
  severe: 'Stay indoors and avoid travel. Follow Mangaluru emergency response instructions.',
};

export function createCitizenController({ getUser, setUser, onNav }) {
  const state = {
    tab: 'home',
    wards: [],
    dashboard: null,
    myReports: null,
    myFilter: { status: '', page: 1 },
    loading: false,
    error: '',
    submittingReport: false,
    selectedFile: null,
    homeMap: null,
    pickerMap: null,
    detectedWard: null,
    locationConfirmed: false,
  };

  function destroyMaps(which = 'all') {
    if ((which === 'all' || which === 'home') && state.homeMap) {
      state.homeMap.destroy();
      state.homeMap = null;
    }
    if ((which === 'all' || which === 'picker') && state.pickerMap) {
      state.pickerMap.destroy();
      state.pickerMap = null;
    }
  }

  async function loadHome(container) {
    destroyMaps('home');
    state.loading = true;
    state.error = '';
    container.innerHTML = `<h2>Hello, ${esc(getUser().name.split(' ')[0])}</h2><p class="sub">Live monsoon flood outlook for your ward</p>${loadingBox('Loading ward risk and weather forecast…')}`;

    try {
      const [dash, wardsRes] = await Promise.all([apiRequest('/me/dashboard'), apiRequest('/wards')]);
      state.dashboard = dash;
      state.wards = wardsRes.items || [];
      updateThreeData({
        wards: state.wards,
        rainMm: dash.weather?.rainMm24h ?? 40,
      });
      renderHome(container);
      mountWardModel();
      const mapHost = $('[data-home-map]', container);
      if (mapHost) {
        state.homeMap = createWardMap({
          root: mapHost,
          mode: 'citizen',
          riskItems: state.wards,
          simulated: Boolean(dash.simulated),
          selectedWardNo: dash.ward?.wardNo ?? null,
        });
      }
    } catch (err) {
      state.error = err.message || 'Unable to load dashboard';
      container.innerHTML = `<h2>Hello, ${esc(getUser().name.split(' ')[0])}</h2>${errorBanner(state.error)}`;
    } finally {
      state.loading = false;
    }
  }

  function renderHome(container) {
    const d = state.dashboard;
    if (!d) return;
    const u = getUser();
    const risk = d.risk || { score: 0, level: 'low', factors: [], why: 'No risk score computed yet.', stale: false };
    const color = levelColor(risk.level || risk.score);
    const hourly = (d.weather?.hourly || []).slice(0, 24);
    const labels = hourly.map((p, i) => {
      if (i % 4 !== 0) return '';
      const dt = new Date(p.time);
      return `${String(dt.getHours()).padStart(2, '0')}h`;
    });
    const precipSeries = hourly.map((p) => Number(p.precipitationMm || 0));

    container.innerHTML = `
      <h2>Hello, ${esc(u.name.split(' ')[0])}</h2>
      <p class="sub">Flood outlook and ward telemetry (Asia/Kolkata)</p>

      ${
        d.simulated
          ? `<div class="sim-banner" role="status">
              <span><strong>SIMULATED MODE ACTIVE:</strong> Ward risk reflects an admin demo rainfall scenario${d.simulationExpiresAt ? ` until ${esc(fmtIst(d.simulationExpiresAt))}` : ''}.</span>
            </div>`
          : ''
      }

      <div class="row between">
        <div class="row" style="margin:0">
          <label for="mw" style="margin:0">Your ward</label>
          <select id="mw" aria-label="Select your ward">
            ${state.wards.map((w) => `<option value="${w.id}" ${w.id === d.ward.id ? 'selected' : ''}>${esc(w.name)} (${w.elevationM} m)</option>`).join('')}
          </select>
        </div>
        <div class="chips-wrap">
          ${risk.stale ? `<span class="chip stale" title="Weather feed delayed; using cached Open-Meteo reading">Cached weather (stale)</span>` : `<span class="chip">Open-Meteo live</span>`}
          ${risk.updatedAt ? `<span class="chip">Updated ${esc(fmtIst(risk.updatedAt))}</span>` : ''}
        </div>
      </div>

      <div class="grid g2">
        <div class="card">
          <div class="row between" style="margin-bottom:8px">
            <h3 style="margin:0">${esc(d.ward.name)} flood risk</h3>
            ${riskTag(risk.level)}
          </div>
          <div class="big" style="color:${color}">${risk.score}</div>
          <div class="bar" style="margin:12px 0"><i style="width:${risk.score}%;background:${color}"></i></div>
          <p style="margin:8px 0">${esc(risk.why || '')}</p>
          <p style="color:var(--mute);margin:6px 0 12px">${esc(TIPS[risk.level] || TIPS.low)}</p>
          ${
            risk.factors?.length
              ? `<details>
                  <summary style="cursor:pointer;color:var(--teal);font-size:13px;font-weight:600">Why this score? (${risk.factors.length} factors)</summary>
                  <div style="margin-top:10px">
                    ${risk.factors
                      .map(
                        (f) => `<div class="factor-row">
                        <div class="factor-head">
                          <span>${esc(f.label)} (${esc(f.value)} ${esc(f.unit)})</span>
                          <b>+${f.contribution} / ${f.maxPoints} pts</b>
                        </div>
                        <div class="bar"><i style="width:${Math.round((f.contribution / Math.max(1, f.maxPoints)) * 100)}%;background:${color}"></i></div>
                      </div>`,
                      )
                      .join('')}
                  </div>
                </details>`
              : ''
          }
        </div>

        <div class="card">
          <h3>Rain forecast, next 24h (mm/h)</h3>
          <p class="hint" style="margin-top:0;margin-bottom:10px">
            Past 24h: <b>${Number(d.weather?.rainMm24h ?? 0).toFixed(1)} mm</b> · Next 1h: <b>${Number(d.weather?.rainMmNext1h ?? 0).toFixed(1)} mm/h</b>
          </p>
          ${
            hourly.length
              ? svgGroupedBars(labels, [{ v: precipSeries, c: '#60a5fa' }], 125)
              : emptyBox('No hourly rainfall forecast cached yet.')
          }
        </div>

        <div class="card" style="grid-column:1/-1">
          <h3>Ward flood risk in 3D</h3>
          <div class="m3d" id="m3d" role="img" aria-label="3D model of Mangaluru ward flood risk. Column height indicates risk and water level follows rainfall."></div>
          <small style="color:var(--mute)">Drag to rotate. Column height is ward risk (0–100); the water level rises with rainfall.</small>
        </div>

        <div class="card" style="grid-column:1/-1">
          <div class="row between" style="margin-bottom:6px">
            <h3 style="margin:0">Verified ward map</h3>
            <span class="chip">60 KGIS wards · OSM tiles</span>
          </div>
          <p class="hint" style="margin-top:0">Boundaries are the official KGIS export; colours show modelled flood risk, not an official hazard map.</p>
          <div data-home-map></div>
        </div>

        <div class="card">
          <h3>Ward &amp; city alerts</h3>
          ${
            (d.alerts || []).length
              ? d.alerts
                  .map(
                    (a) => `<div class="alert" style="--c:${levelColor(a.level)}">
                      <div class="row between" style="margin-bottom:4px">
                        <b>${esc(levelLabel(a.level))} · ${esc(a.wardName)}</b>
                        <span class="chip ${a.source === 'ai_auto' ? 'a' : ''}">${a.source === 'ai_auto' ? 'AI Auto' : 'Manual'}</span>
                      </div>
                      <div>${esc(a.message)}</div>
                      <small>${esc(fmtIst(a.createdAt))} by ${esc(a.createdBy)}</small>
                    </div>`,
                  )
                  .join('')
              : emptyBox('No active alerts for your ward.')
          }
        </div>

        <div class="card">
          <h3>Your reports</h3>
          <div class="grid g4" style="grid-template-columns:repeat(3,1fr)">
            <div><small style="color:var(--mute)">Open</small><div class="big" style="font-size:38px;color:var(--red)">${d.reportCounts?.open ?? 0}</div></div>
            <div><small style="color:var(--mute)">In progress</small><div class="big" style="font-size:38px;color:var(--amb)">${d.reportCounts?.in_progress ?? 0}</div></div>
            <div><small style="color:var(--mute)">Resolved</small><div class="big" style="font-size:38px;color:var(--teal)">${d.reportCounts?.resolved ?? 0}</div></div>
          </div>
          <div class="row" style="margin-top:16px;margin-bottom:0">
            <button class="btn s" data-tab="new">Report an issue</button>
            <button class="btn o s" data-tab="mine">View my reports</button>
          </div>
        </div>
      </div>
    `;
  }

  async function detectWard(container, lat, lng, { clearConfirmation = true } = {}) {
    const el = $('#rdetect', container);
    if (!el) return state.detectedWard;
    el.innerHTML = 'Detecting ward from verified boundaries…';
    if (clearConfirmation) {
      // Clear before the request starts. Clearing after it resolves can undo a
      // confirmation the user made while the lookup was still in flight.
      state.locationConfirmed = false;
      const confirm = $('#rconfirm', container);
      if (confirm) confirm.checked = false;
    }
    try {
      const res = await apiRequest(
        `/wards/lookup?${new URLSearchParams({ lat: String(lat), lng: String(lng) })}`,
      );
      state.detectedWard = res.ward;
      if (!res.insideCity || !res.ward) {
        el.style.setProperty('--c', '#ef4444');
        el.innerHTML =
          '<b>Outside MCC boundary.</b> Please move the pin inside Mangaluru City Corporation limits.';
      } else {
        el.style.setProperty('--c', '#14b8a6');
        el.innerHTML = `<b>Detected ward ${res.ward.wardNo} · ${esc(res.ward.wardName)}</b><br><small>KGIS code ${esc(res.ward.kgisWardCode)}. Confirm below before submitting.</small>`;
      }
    } catch (err) {
      state.detectedWard = null;
      state.locationConfirmed = false;
      el.style.setProperty('--c', '#ef4444');
      el.innerHTML = `<b>Ward lookup failed.</b> ${esc(err.message || 'Please try again.')}`;
    }
    return state.detectedWard;
  }

  async function loadNewReport(container) {
    destroyMaps('picker');
    state.detectedWard = null;
    state.locationConfirmed = false;
    if (!state.wards.length) {
      try {
        const res = await apiRequest('/wards');
        state.wards = res.items || [];
      } catch (err) {
        container.innerHTML = `<h2>Report an issue</h2>${errorBanner(err.message)}`;
        return;
      }
    }
    container.innerHTML = `
      <h2>Report an issue</h2>
      <p class="sub">Blocked drains and waterlogging raise your ward’s flood risk, so please report them early.</p>
      <form class="card" id="rf" data-cursor="leaf" style="max-width:900px" novalidate>
        <div class="row between" style="margin-bottom:8px">
          <div>
            <h3 style="margin:0">Pin the exact location</h3>
            <p class="hint" style="margin:2px 0 0">Click the map or use GPS. The ward is detected server-side from verified boundaries.</p>
          </div>
          <button type="button" class="btn o s" id="btn-gps">Use my location</button>
        </div>
        <div data-pick-map></div>
        <div id="rdetect" class="alert" style="--c:#60a5fa;margin-top:10px">No location selected yet.</div>

        <div class="grid g2" style="gap:10px;margin-top:12px">
          <div><label for="rlat" style="margin-top:0">Latitude</label><input id="rlat" type="number" step="0.0000001" placeholder="12.8705000" required></div>
          <div><label for="rlng" style="margin-top:0">Longitude</label><input id="rlng" type="number" step="0.0000001" placeholder="74.8427000" required></div>
        </div>

        <label class="gis-check" style="margin-top:12px">
          <input id="rconfirm" type="checkbox" required>
          <span>I confirm the detected ward is correct for this location.</span>
        </label>

        <label for="rt">Issue type</label>
        <select id="rt" required>
          <option value="overflowing_bin">Overflowing bin</option>
          <option value="illegal_dumping">Illegal dumping</option>
          <option value="blocked_drain">Blocked drain</option>
          <option value="waterlogging">Waterlogging</option>
          <option value="fallen_tree">Fallen tree</option>
        </select>

        <label for="rs">Severity</label>
        <select id="rs" required>
          <option value="1">1 — Minor</option>
          <option value="2" selected>2 — Serious</option>
          <option value="3">3 — Urgent</option>
        </select>

        <label for="rd">What did you see?</label>
        <textarea id="rd" required minlength="5" maxlength="1000" placeholder="Describe exact landmark, street, or drain condition (min 5 characters)…"></textarea>

        <label for="rphoto">Photo evidence (optional, JPG/PNG/WebP, max 5 MB)</label>
        <input id="rphoto" type="file" accept="image/*" capture="environment">
        <div id="rphoto-preview" class="hint">EXIF/GPS metadata is automatically stripped on upload for privacy.</div>

        <div id="rf-err" class="err" role="alert"></div>
        <button class="btn full" id="rf-submit" ${state.submittingReport ? 'disabled' : ''}>Submit report</button>
      </form>
    `;

    $('#rphoto', container)?.addEventListener('change', (e) => {
      const file = e.target.files?.[0] || null;
      state.selectedFile = file;
      const prev = $('#rphoto-preview', container);
      if (!file) {
        prev.textContent = 'EXIF/GPS metadata is automatically stripped on upload for privacy.';
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        $('#rf-err', container).textContent = 'Selected photo exceeds the 5 MB limit.';
        e.target.value = '';
        state.selectedFile = null;
        return;
      }
      $('#rf-err', container).textContent = '';
      const url = URL.createObjectURL(file);
      prev.innerHTML = `<img class="thumb" loading="lazy" decoding="async" src="${url}" alt="Selected report photo preview">`;
    });

    const pickHost = $('[data-pick-map]', container);
    if (pickHost) {
      state.pickerMap = createWardMap({
        root: pickHost,
        mode: 'citizen',
        riskItems: state.wards,
        onWardSelect: ({ wardNo, latlng }) => {
          const risk = state.wards.find((w) => w.wardNo === wardNo);
          const lat = latlng?.lat ?? risk?.lat;
          const lng = latlng?.lng ?? risk?.lng;
          if (lat === undefined || lng === undefined) return;
          $('#rlat', container).value = Number(lat).toFixed(7);
          $('#rlng', container).value = Number(lng).toFixed(7);
          detectWard(container, lat, lng);
        },
      });
    }

    $('#btn-gps', container)?.addEventListener('click', () => {
      const detectEl = $('#rdetect', container);
      if (!navigator.geolocation) {
        const msg = 'Location is not supported by this browser. Enter latitude and longitude manually or tap the map.';
        if (detectEl) detectEl.innerHTML = `<b>Location unavailable.</b> ${esc(msg)}`;
        toast(msg);
        return;
      }
      if (detectEl) detectEl.textContent = 'Requesting your location…';
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          $('#rlat', container).value = lat.toFixed(7);
          $('#rlng', container).value = lng.toFixed(7);
          detectWard(container, lat, lng);
          toast('Location captured');
        },
        (err) => {
          const msg =
            err?.code === 1
              ? 'Location permission was denied. Allow location access, or tap the map / enter coordinates manually.'
              : err?.code === 3
                ? 'Location request timed out. Try again, or tap the map / enter coordinates manually.'
                : 'Unable to capture your location. Tap the map or enter coordinates manually.';
          if (detectEl) detectEl.innerHTML = `<b>Location error.</b> ${esc(msg)}`;
          toast(msg);
        },
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
      );
    });
  }

  async function loadMyReports(container) {
    container.innerHTML = `<h2>My reports</h2><p class="sub">Track your submitted issues and status timeline updates.</p>${loadingBox('Loading your reports…')}`;
    try {
      const params = new URLSearchParams({
        page: String(state.myFilter.page),
        limit: '10',
      });
      if (state.myFilter.status) params.set('status', state.myFilter.status);
      const data = await apiRequest(`/me/reports?${params.toString()}`);
      state.myReports = data;
      renderMyReports(container);
    } catch (err) {
      container.innerHTML = `<h2>My reports</h2>${errorBanner(err.message)}`;
    }
  }

  function renderMyReports(container) {
    const data = state.myReports;
    const items = data?.items || [];
    container.innerHTML = `
      <h2>My reports</h2>
      <p class="sub">Status updates from the city team appear here.</p>
      <div class="row">
        <label for="my-st-filter" style="margin:0">Status</label>
        <select id="my-st-filter">
          <option value="">All statuses</option>
          <option value="open" ${state.myFilter.status === 'open' ? 'selected' : ''}>Open</option>
          <option value="in_progress" ${state.myFilter.status === 'in_progress' ? 'selected' : ''}>In progress</option>
          <option value="resolved" ${state.myFilter.status === 'resolved' ? 'selected' : ''}>Resolved</option>
        </select>
        <button class="btn s" data-tab="new">+ New report</button>
      </div>
      <div class="card">
        ${
          items.length
            ? `<div class="tw"><table>
                <thead><tr><th>#</th><th>Time (IST)</th><th>Ward</th><th>Issue</th><th>Severity</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  ${items
                    .map(
                      (r) => `<tr>
                        <td>#${r.id}</td>
                        <td>${esc(fmtIst(r.createdAt))}</td>
                        <td>${esc(r.wardName)}</td>
                        <td><b>${esc(typeLabel(r.type))}</b><br><small style="color:var(--mute)">${esc(r.description)}</small></td>
                        <td>${'●'.repeat(r.severity)}</td>
                        <td>${statusTag(r.status)}</td>
                        <td><button class="btn o s" data-my-detail="${r.id}">Timeline</button></td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table></div>`
            : emptyBox('You have not submitted any reports matching this filter yet.')
        }
        ${pagerHtml(data?.pagination, 'my-reports')}
      </div>
    `;
  }

  async function openMyReportDetail(id) {
    openModal(`Report #${id}`, loadingBox('Loading status timeline…'));
    try {
      const { report: r } = await apiRequest(`/me/reports/${id}`);
      const html = `
        <div class="row between">
          <span><b>${esc(typeLabel(r.type))}</b> · ${esc(r.wardName)}</span>
          ${statusTag(r.status)}
        </div>
        <p>${esc(r.description)}</p>
        <p class="hint">Submitted: ${esc(fmtIst(r.createdAt))}${r.assignedTo ? ` · Assigned team: <b>${esc(r.assignedTo)}</b>` : ''}</p>
        ${r.lat !== null && r.lng !== null ? `<p class="hint">Coordinates: ${r.lat}, ${r.lng}</p>` : ''}
        ${r.photoUrl ? `<img class="thumb" loading="lazy" decoding="async" src="${esc(resolveAssetUrl(r.photoUrl))}" alt="Uploaded report evidence">` : ''}
        <h4 style="margin-top:16px">Status timeline</h4>
        <ul class="timeline">
          ${(r.statusHistory || [])
            .map(
              (h) => `<li>
                <div><b>${esc(h.newStatus.replace(/_/g, ' '))}</b> · <small style="color:var(--mute)">${esc(fmtIst(h.createdAt))}</small></div>
                <div class="hint" style="margin:2px 0 0">${esc(h.note || 'Status updated')} (${esc(h.changedByName)})</div>
              </li>`,
            )
            .join('')}
        </ul>
      `;
      openModal(`Report #${id} Timeline`, html);
    } catch (err) {
      openModal(`Report #${id}`, errorBanner(err.message));
    }
  }

  async function render(container) {
    if (state.tab === 'home') return loadHome(container);
    if (state.tab === 'new') return loadNewReport(container);
    return loadMyReports(container);
  }

  async function handleSubmit(form, container) {
    if (form.id !== 'rf') return false;
    const errEl = $('#rf-err', form);
    const btn = $('#rf-submit', form);
    const desc = $('#rd', form).value.trim();
    if (desc.length < 5) {
      errEl.textContent = 'Please provide at least 5 characters describing the issue.';
      return true;
    }

    const latVal = $('#rlat', form).value.trim();
    const lngVal = $('#rlng', form).value.trim();
    if (!latVal || !lngVal) {
      errEl.textContent = 'Click the map or use GPS to capture both latitude and longitude.';
      return true;
    }

    btn.disabled = true;
    btn.textContent = 'Detecting ward…';
    const detected = await detectWard(container, Number(latVal), Number(lngVal), {
      clearConfirmation: false,
    });
    if (!detected) {
      errEl.textContent = 'This location is outside MCC boundaries or could not be verified.';
      btn.disabled = false;
      btn.textContent = 'Submit report';
      return true;
    }
    if (!$('#rconfirm', form).checked) {
      errEl.textContent = 'Please confirm the detected ward before submitting.';
      btn.disabled = false;
      btn.textContent = 'Submit report';
      return true;
    }

    const fd = new FormData();
    fd.append('type', $('#rt', form).value);
    fd.append('severity', $('#rs', form).value);
    fd.append('description', desc);
    fd.append('lat', latVal);
    fd.append('lng', lngVal);
    if (state.selectedFile) {
      fd.append('photo', state.selectedFile);
    }

    errEl.textContent = '';
    btn.disabled = true;
    btn.textContent = 'Submitting…';
    try {
      await apiRequest('/reports', { method: 'POST', body: fd });
      state.selectedFile = null;
      toast('Report submitted. Thank you!');
      state.tab = 'mine';
      state.myFilter.page = 1;
      onNav('mine');
      await render(container);
    } catch (err) {
      errEl.textContent = err.message || 'Failed to submit report';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Submit report';
    }
    return true;
  }

  async function handleChange(target, container) {
    if (target.id === 'mw') {
      try {
        const res = await apiRequest('/me/ward', {
          method: 'PATCH',
          body: { wardId: Number(target.value) },
        });
        const u = getUser();
        setUser({ ...u, wardId: res.wardId, wardName: res.wardName });
        toast(`Default ward switched to ${res.wardName}`);
        await loadHome(container);
      } catch (err) {
        toast(err.message);
      }
      return true;
    }
    if ((target.id === 'rlat' || target.id === 'rlng') && $('#rf', container)) {
      const lat = $('#rlat', container).value.trim();
      const lng = $('#rlng', container).value.trim();
      if (lat && lng) await detectWard(container, Number(lat), Number(lng));
      return true;
    }
    if (target.id === 'rconfirm') {
      state.locationConfirmed = Boolean(target.checked);
      return true;
    }
    if (target.id === 'my-st-filter') {
      state.myFilter.status = target.value;
      state.myFilter.page = 1;
      await loadMyReports(container);
      return true;
    }
    return false;
  }

  async function handleClick(btn, container) {
    if (btn.dataset.myDetail) {
      await openMyReportDetail(Number(btn.dataset.myDetail));
      return true;
    }
    if (btn.dataset.pager === 'my-reports') {
      state.myFilter.page = Number(btn.dataset.page);
      await loadMyReports(container);
      return true;
    }
    if (btn.dataset.act === 'retry') {
      await render(container);
      return true;
    }
    return false;
  }

  return {
    getNavItems: () => [
      ['home', 'My dashboard'],
      ['new', 'Report an issue'],
      ['mine', 'My reports'],
    ],
    getTab: () => state.tab,
    setTab: (t) => {
      state.tab = t;
    },
    render,
    handleSubmit,
    handleChange,
    handleClick,
    cleanup: () => {
      disposeWardModel();
      destroyMaps('all');
    },
  };
}
