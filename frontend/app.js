import { apiRequest } from './api.js';

const fontLink = document.querySelector('#inter-font');
if (fontLink && !(window.matchMedia?.('(max-width: 760px)').matches)) fontLink.media = 'all';

const initCivicCursor = async () => {
  if (window.matchMedia?.('(max-width: 760px), (pointer: coarse)').matches) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try {
    const mod = await import('./cursor.js');
    mod.initCivicCursor();
  } catch {
    // The custom cursor is decorative; ignore load failures.
  }
};
import { initThreeBackground } from './three-bg.js';
import { $, $$, esc, fmtIst, loadingBox, toast } from './ui.js';

let currentUser = null;
let authRole = 'CITIZEN'; // CITIZEN | ADMIN
let authMode = 'in'; // in | up | forgot | reset
let authError = '';
let authSuccess = '';
let publicWards = [];
let resetTokenFromUrl = '';
let unreadCount = 0;
let notifOpen = false;
let notifItems = [];
let isSimulated = false;
let controller = null;

// The sign-in screen only needs api.js/ui.js/cursor.js. Dashboard controllers
// (and their map/3D dependencies) are fetched after authentication.
async function buildController() {
  if (!currentUser) return null;
  if (currentUser.role === 'ADMIN') {
    const { createAdminController } = await import('./admin.js');
    return createAdminController({
      onSimulationChanged: (sim) => {
        isSimulated = Boolean(sim);
        const chip = $('#sim-top-chip');
        if (chip) chip.hidden = !isSimulated;
      },
    });
  }
  const { createCitizenController } = await import('./citizen.js');
  return createCitizenController({
    getUser: () => currentUser,
    setUser: (u) => {
      currentUser = u;
    },
    onNav: (tab) => updateActiveNav(tab),
  });
}

function updateActiveNav(tab) {
  $$('.side button[data-tab]').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === tab);
  });
}

function renderAuthView() {
  document.body.classList.remove('dash');
  const isAdm = authRole === 'ADMIN';
  let title = isAdm ? 'Admin sign in' : 'Citizen sign in';
  if (!isAdm && authMode === 'up') title = 'Create citizen account';
  if (authMode === 'forgot') title = 'Reset password';
  if (authMode === 'reset') title = 'Choose new password';

  $('#app').innerHTML = `
    <div class="auth">
      <div class="pulse" aria-hidden="true"><i></i><i></i><i></i></div>
      <section class="hero">
        <h1>CivicPulse</h1>
        <p>AI-powered urban waste and monsoon flood early warning, built for Mangaluru city teams and the people who live in the wards.</p>
        <ul>
          <li>Live Open-Meteo rainfall telemetry and explainable ward flood risk</li>
          <li>Report waste and blocked drains with photo &amp; GPS in under a minute</li>
          <li>Admins get real-time KPIs, full audit logs, and PDF/CSV weekly reports</li>
        </ul>
      </section>

      <div class="box">
        <div class="seg" role="tablist" aria-label="Account type">
          <button type="button" class="${!isAdm ? 'on' : ''}" data-role="CITIZEN">Citizen</button>
          <button type="button" class="${isAdm ? 'on' : ''}" data-role="ADMIN">Admin</button>
        </div>

        <form id="af" novalidate>
          <h2 style="font-size:25px;margin-bottom:4px">${esc(title)}</h2>

          ${
            authMode === 'forgot'
              ? `<label for="em">Registered email</label>
                 <input id="em" type="email" required autocomplete="email" placeholder="you@civicpulse.in">`
              : authMode === 'reset'
                ? `<label for="rtok">Reset token</label>
                   <input id="rtok" required value="${esc(resetTokenFromUrl)}" placeholder="Paste token from email">
                   <label for="pw">New password</label>
                   <input id="pw" type="password" required minlength="8" autocomplete="new-password" placeholder="Min 8 chars, upper, lower, digit">`
                : `
                  ${
                    !isAdm && authMode === 'up'
                      ? `<label for="nm">Full name</label>
                         <input id="nm" required minlength="2" autocomplete="name" placeholder="Asha Rao">
                         <label for="wd">Your Mangaluru ward</label>
                         <select id="wd" required>
                           ${publicWards.map((w) => `<option value="${w.id}">${esc(w.name)} (${w.elevationM} m)</option>`).join('') || '<option value="">Loading wards…</option>'}
                         </select>
                         <label for="ph">Phone (optional, for SMS alerts)</label>
                         <input id="ph" type="tel" autocomplete="tel" placeholder="+919845001101">`
                      : ''
                  }
                  <label for="em">Email</label>
                  <input id="em" type="email" required autocomplete="username" placeholder="${isAdm ? 'admin@civicpulse.in' : 'asha.rao@civicpulse.in'}">
                  <label for="pw">Password</label>
                  <input id="pw" type="password" required minlength="${authMode === 'up' ? 8 : 1}" autocomplete="${authMode === 'up' ? 'new-password' : 'current-password'}">
                  ${authMode === 'up' ? '<p class="hint">At least 8 characters with uppercase, lowercase, and a digit.</p>' : ''}
                `
          }

          <div class="err" role="alert">${esc(authError)}</div>
          ${authSuccess ? `<div class="ok-msg" role="status">${esc(authSuccess)}</div>` : ''}

          <button class="btn full" id="af-submit">
            ${
              authMode === 'forgot'
                ? 'Send reset link'
                : authMode === 'reset'
                  ? 'Update password'
                  : !isAdm && authMode === 'up'
                    ? 'Create account'
                    : 'Sign in'
            }
          </button>
        </form>

        <div class="row between" style="margin-top:14px;margin-bottom:0">
          ${
            !isAdm && authMode !== 'forgot' && authMode !== 'reset'
              ? `<button type="button" class="link-btn" data-mode="${authMode === 'up' ? 'in' : 'up'}">${authMode === 'up' ? 'Already have an account? Sign in' : 'New citizen? Create account'}</button>`
              : '<span></span>'
          }
          ${
            authMode === 'in'
              ? '<button type="button" class="link-btn" data-mode="forgot">Forgot password?</button>'
              : `<button type="button" class="link-btn" data-mode="in">Back to sign in</button>`
          }
        </div>
      </div>
    </div>
  `;
}

function renderShell() {
  document.body.classList.add('dash');
  const isAdm = currentUser.role === 'ADMIN';
  const nav = controller.getNavItems();
  const activeTab = controller.getTab();

  $('#app').innerHTML = `
    <header class="top">
      <div class="top-brand">
        <span>CivicPulse</span>
        <span class="chip ${isAdm ? 'a' : ''}">${isAdm ? 'Admin' : 'Citizen'}</span>
        <span id="sim-top-chip" class="chip sim" ${isSimulated ? '' : 'hidden'}>SIMULATED</span>
      </div>
      <div class="notif-wrap">
        <button class="btn o s" id="btn-notif" aria-expanded="${notifOpen}" aria-label="Notifications">
          Notifications <span class="notif-badge" id="notif-badge" ${unreadCount > 0 ? '' : 'hidden'}>${unreadCount}</span>
        </button>
        <div class="notif-panel" id="notif-panel" ${notifOpen ? '' : 'hidden'}></div>
      </div>
      <span class="hint" style="margin:0">${esc(currentUser.name)}</span>
      <button class="btn o s" data-act="out">Sign out</button>
    </header>
    <div class="wrap">
      <nav class="side" aria-label="Primary navigation">
        ${nav.map(([k, lbl]) => `<button class="${activeTab === k ? 'on' : ''}" data-tab="${k}">${esc(lbl)}</button>`).join('')}
      </nav>
      <main id="v" tabindex="-1"></main>
    </div>
  `;

  refreshNotificationsBadge();
  const main = $('#v');
  controller.render(main);
}

async function refreshNotificationsBadge() {
  if (!currentUser) return;
  try {
    const res = await apiRequest('/notifications?limit=15');
    unreadCount = res.unreadCount ?? 0;
    notifItems = res.items || [];
    const badge = $('#notif-badge');
    if (badge) {
      badge.textContent = String(unreadCount);
      badge.hidden = unreadCount <= 0;
    }
    if (notifOpen) renderNotifPanel();
  } catch {
    // Non-critical background indicator
  }
}

function renderNotifPanel() {
  const panel = $('#notif-panel');
  if (!panel) return;
  panel.hidden = !notifOpen;
  if (!notifOpen) return;

  panel.innerHTML = `
    <div class="row between" style="margin-bottom:10px">
      <b>Notifications</b>
      ${unreadCount > 0 ? '<button class="link-btn" data-act="read-all-notif">Mark all read</button>' : ''}
    </div>
    ${
      notifItems.length
        ? notifItems
            .map(
              (n) => `<div class="notif-item ${n.readAt ? '' : 'unread'}">
                <div class="row between" style="margin-bottom:3px">
                  <b style="font-size:13px">${esc(n.title)}</b>
                  ${!n.readAt ? `<button class="link-btn" data-read-notif="${n.id}" style="font-size:11.5px">Mark read</button>` : ''}
                </div>
                <div style="font-size:12.5px;color:var(--mute)">${esc(n.body)}</div>
                <small style="color:var(--mute)">${esc(fmtIst(n.createdAt))}</small>
              </div>`,
            )
            .join('')
        : '<div class="hint">You have no notifications yet.</div>'
    }
  `;
}

async function bootstrap() {
  const params = new URLSearchParams(window.location.search);
  const tokenParam = params.get('resetToken');
  if (tokenParam) {
    resetTokenFromUrl = tokenParam;
    authMode = 'reset';
  }

  $('#app').innerHTML = `<div style="min-height:100vh;display:grid;place-items:center">${loadingBox('Starting CivicPulse…')}</div>`;

  try {
    const wardsRes = await apiRequest('/auth/wards');
    publicWards = wardsRes.items || [];
  } catch {
    publicWards = [];
  }

  // Do not call authenticated endpoints when there is no session cookie;
  // a 401/refresh pair is expected noise on a fresh visit and hurts audits.
  if (!document.cookie.split('; ').some((c) => c.startsWith('cp_refresh=') || c.startsWith('cp_access='))) {
    renderAuthView();
    return;
  }

  try {
    const me = await apiRequest('/auth/me', { retryOn401: true });
    if (me?.user) {
      currentUser = me.user;
      controller = await buildController();
      renderShell();
      return;
    }
  } catch {
    // Not signed in
  }

  renderAuthView();
}

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) {
    if (notifOpen && !e.target.closest('.notif-wrap')) {
      notifOpen = false;
      renderNotifPanel();
    }
    return;
  }

  if (btn.dataset.role) {
    authRole = btn.dataset.role;
    if (authRole === 'ADMIN' && authMode === 'up') authMode = 'in';
    authError = '';
    authSuccess = '';
    renderAuthView();
    return;
  }

  if (btn.dataset.mode) {
    authMode = btn.dataset.mode;
    authError = '';
    authSuccess = '';
    renderAuthView();
    return;
  }

  if (!currentUser || !controller) return;

  if (btn.id === 'btn-notif') {
    notifOpen = !notifOpen;
    btn.setAttribute('aria-expanded', String(notifOpen));
    renderNotifPanel();
    if (notifOpen) refreshNotificationsBadge();
    return;
  }

  if (btn.dataset.act === 'read-all-notif') {
    await apiRequest('/notifications/read-all', { method: 'PATCH' });
    await refreshNotificationsBadge();
    return;
  }

  if (btn.dataset.readNotif) {
    await apiRequest(`/notifications/${btn.dataset.readNotif}`, {
      method: 'PATCH',
      body: { read: true },
    });
    await refreshNotificationsBadge();
    return;
  }

  if (btn.dataset.act === 'out') {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout network error
    }
    controller.cleanup();
    controller = null;
    currentUser = null;
    notifOpen = false;
    isSimulated = false;
    authError = '';
    authSuccess = '';
    renderAuthView();
    toast('Signed out');
    return;
  }

  if (btn.dataset.tab) {
    const t = btn.dataset.tab;
    controller.setTab(t);
    updateActiveNav(t);
    await controller.render($('#v'));
    return;
  }

  await controller.handleClick(btn, $('#v'));
});

document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;

  if (form.id === 'af') {
    const submitBtn = $('#af-submit', form);
    authError = '';
    authSuccess = '';
    submitBtn.disabled = true;

    try {
      if (authMode === 'forgot') {
        const res = await apiRequest('/auth/forgot-password', {
          method: 'POST',
          body: { email: $('#em', form).value.trim() },
        });
        authSuccess = res.message;
        renderAuthView();
      } else if (authMode === 'reset') {
        const res = await apiRequest('/auth/reset-password', {
          method: 'POST',
          body: {
            token: $('#rtok', form).value.trim(),
            newPassword: $('#pw', form).value,
          },
        });
        authMode = 'in';
        authSuccess = res.message;
        window.history.replaceState({}, '', '/');
        renderAuthView();
      } else if (authMode === 'up' && authRole === 'CITIZEN') {
        const res = await apiRequest('/auth/register', {
          method: 'POST',
          body: {
            name: $('#nm', form).value.trim(),
            email: $('#em', form).value.trim(),
            password: $('#pw', form).value,
            wardId: Number($('#wd', form).value),
            phone: $('#ph', form).value.trim(),
          },
        });
        currentUser = res.user;
        controller = await buildController();
        renderShell();
        toast('Welcome to CivicPulse!');
      } else {
        const res = await apiRequest('/auth/login', {
          method: 'POST',
          body: {
            email: $('#em', form).value.trim(),
            password: $('#pw', form).value,
            portalRole: authRole,
          },
        });
        currentUser = res.user;
        controller = await buildController();
        renderShell();
      }
    } catch (err) {
      authError = err.message || 'Authentication failed';
      renderAuthView();
    }
    return;
  }

  if (controller) {
    await controller.handleSubmit(form, $('#v'));
  }
});

document.addEventListener('change', async (e) => {
  if (controller) {
    await controller.handleChange(e.target, $('#v'));
  }
});

document.addEventListener('input', (e) => {
  if (controller?.handleInput) {
    controller.handleInput(e.target);
  }
});

initCivicCursor();
initThreeBackground();
bootstrap();
