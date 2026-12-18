/**
 * CivicPulse weather-cloud cursor.
 *
 * Desktop mouse only. The custom elements never receive pointer events, so
 * Leaflet dragging/zoom/clicks and all native form behaviour stay untouched.
 */

const MAP_SELECTOR = '.leaflet-container, [data-gis-map], .gis-map';
const FLOOD_SELECTOR =
  '[data-flood-risk="moderate"], [data-flood-risk="high"], [data-flood-risk="severe"]';
const INTERACTIVE_SELECTOR =
  'a, button, select, summary, [role="button"], [role="link"], .btn, label[for]';
const LEAF_SELECTOR = '[data-cursor="leaf"], .sustainability, [data-sustainability]';
const TEXT_SELECTOR = [
  'input:not([type])',
  'input[type="text"]',
  'input[type="email"]',
  'input[type="password"]',
  'input[type="number"]',
  'input[type="search"]',
  'input[type="tel"]',
  'input[type="url"]',
  'input[type="date"]',
  'input[type="time"]',
  'input[type="datetime-local"]',
  'textarea',
  '[contenteditable="true"]',
].join(',');

const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

let active = false;
let visible = false;
let raf = 0;
let root = null;
const onVisibility = () => {
  if (document.hidden) hide();
  else show();
};
let trail = [];
const target = { x: 0, y: 0 };
const current = { x: 0, y: 0 };
const trailPoints = [];

const CLOUD_SVG = `
  <svg viewBox="0 0 40 28" focusable="false" aria-hidden="true">
    <defs>
      <linearGradient id="cpCloudFill" x1="4" y1="3" x2="32" y2="25" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#ffffff"/>
        <stop offset="0.42" stop-color="#a7f3ea"/>
        <stop offset="1" stop-color="#2dd4bf"/>
      </linearGradient>
    </defs>
    <path d="M12.4 22.5h17.1a6.1 6.1 0 0 0 .8-12.13A9.1 9.1 0 0 0 12.1 10.2 6.15 6.15 0 0 0 12.4 22.5Z"
      fill="url(#cpCloudFill)" stroke="rgba(255,255,255,.82)" stroke-width="1.1"
      stroke-linejoin="round"/>
  </svg>`;

const PIN_SVG = `
  <svg viewBox="0 0 28 34" focusable="false" aria-hidden="true">
    <defs>
      <linearGradient id="cpPinFill" x1="5" y1="2" x2="23" y2="30" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#d8fffa"/>
        <stop offset="0.5" stop-color="#5eead4"/>
        <stop offset="1" stop-color="#14b8a6"/>
      </linearGradient>
    </defs>
    <path d="M14 1.8c-5.25 0-9.5 4.14-9.5 9.25C4.5 17.5 14 30.4 14 30.4S23.5 17.5 23.5 11.05C23.5 5.94 19.25 1.8 14 1.8Z"
      fill="url(#cpPinFill)" stroke="rgba(255,255,255,.78)" stroke-width="1.1"/>
    <circle cx="14" cy="11.1" r="3.35" fill="#06141a" opacity="0.72"/>
  </svg>`;

const LEAF_SVG = `
  <svg viewBox="0 0 28 28" focusable="false" aria-hidden="true">
    <defs>
      <linearGradient id="cpLeafFill" x1="5" y1="4" x2="23" y2="23" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#ecfffb"/>
        <stop offset="0.55" stop-color="#6ee7d5"/>
        <stop offset="1" stop-color="#2dd4bf"/>
      </linearGradient>
    </defs>
    <path d="M23 4.8C13.3 4.6 6.7 8.7 6.7 15.8c0 3.2 2.1 5.5 5.2 5.5 6.9 0 11.1-6.6 11.1-16.5Z"
      fill="url(#cpLeafFill)" stroke="rgba(255,255,255,.75)" stroke-width="1"/>
    <path d="M8.6 22.3c2.7-4.9 6.1-8.2 11.4-11" fill="none"
      stroke="rgba(6,20,26,.62)" stroke-width="1.2" stroke-linecap="round"/>
  </svg>`;

const DROP_SVG = `
  <svg viewBox="0 0 14 16" focusable="false" aria-hidden="true">
    <defs>
      <linearGradient id="cpDropFill" x1="3" y1="1" x2="11" y2="15" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#e7fffd"/>
        <stop offset="1" stop-color="#38bdf8"/>
      </linearGradient>
    </defs>
    <path d="M7 1.3C4.9 4.5 2.3 7.2 2.3 10a4.7 4.7 0 0 0 9.4 0C11.7 7.2 9.1 4.5 7 1.3Z"
      fill="url(#cpDropFill)" stroke="rgba(255,255,255,.8)" stroke-width="0.8"/>
  </svg>`;

function buildCursor() {
  const el = document.createElement('div');
  el.id = 'cp-cursor';
  el.className = 'cp-cursor';
  el.dataset.mode = 'default';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = `
    <span class="cp-trail" data-trail="0"></span>
    <span class="cp-trail" data-trail="1"></span>
    <span class="cp-trail" data-trail="2"></span>
    <span class="cp-cursor-core">
      <span class="cp-icon cp-icon-cloud">${CLOUD_SVG}</span>
      <span class="cp-icon cp-icon-pin">${PIN_SVG}</span>
      <span class="cp-icon cp-icon-leaf">${LEAF_SVG}</span>
      <span class="cp-icon cp-icon-drop">${DROP_SVG}</span>
      <span class="cp-dot"></span>
      <span class="cp-pulse"></span>
    </span>
  `;
  document.body.appendChild(el);
  root = el;
  trail = Array.from(el.querySelectorAll('[data-trail]'));
  trail.forEach(() => trailPoints.push({ x: 0, y: 0 }));
}

function resolveMode(node) {
  if (!(node instanceof Element)) return 'default';
  if (node.closest(TEXT_SELECTOR)) return 'text';

  const map = node.closest(MAP_SELECTOR);
  if (map) {
    const flooded = node.closest(FLOOD_SELECTOR) || map.closest(FLOOD_SELECTOR);
    return flooded ? 'flood' : 'map';
  }

  if (node.closest(INTERACTIVE_SELECTOR)) return 'interactive';
  if (node.closest(LEAF_SELECTOR)) return 'leaf';
  return 'default';
}

function onMove(event) {
  if (!root) return;
  target.x = event.clientX;
  target.y = event.clientY;

  if (!visible) {
    current.x = target.x;
    current.y = target.y;
    trailPoints.forEach((p) => {
      p.x = target.x;
      p.y = target.y;
    });
    visible = true;
    root.classList.remove('is-hidden');
  }

  const node = document.elementFromPoint(target.x, target.y) || event.target;
  const mode = resolveMode(node);
  root.dataset.mode = mode;
  root.classList.toggle('is-hidden', mode === 'text');
}

function hide() {
  if (root) root.classList.add('is-hidden');
}

function show() {
  if (root && visible) root.classList.remove('is-hidden');
}

function tick() {
  if (!active) return;

  const ease = reducedMotion.matches ? 1 : 0.24;
  current.x += (target.x - current.x) * ease;
  current.y += (target.y - current.y) * ease;

  root.style.setProperty('--cp-x', `${current.x}px`);
  root.style.setProperty('--cp-y', `${current.y}px`);

  if (!reducedMotion.matches) {
    trail.forEach((node, i) => {
      const p = trailPoints[i];
      const lag = 0.2 - i * 0.045;
      p.x += (current.x - p.x) * lag;
      p.y += (current.y - p.y) * lag;
      node.style.setProperty('--cp-x', `${p.x}px`);
      node.style.setProperty('--cp-y', `${p.y}px`);
    });
  }

  raf = requestAnimationFrame(tick);
}

function enable() {
  if (active) return;
  active = true;
  visible = false;
  buildCursor();
  document.documentElement.classList.add('cp-cursor-active');
  document.documentElement.classList.toggle('cp-reduced-motion', reducedMotion.matches);
  window.addEventListener('mousemove', onMove, { passive: true });
  window.addEventListener('blur', hide);
  document.documentElement.addEventListener('mouseleave', hide);
  document.documentElement.addEventListener('mouseenter', show);
  document.addEventListener('visibilitychange', onVisibility);
  raf = requestAnimationFrame(tick);
}

function disable() {
  if (!active) return;
  active = false;
  cancelAnimationFrame(raf);
  window.removeEventListener('mousemove', onMove);
  window.removeEventListener('blur', hide);
  document.documentElement.removeEventListener('mouseleave', hide);
  document.documentElement.removeEventListener('mouseenter', show);
  document.removeEventListener('visibilitychange', onVisibility);
  document.documentElement.classList.remove('cp-cursor-active', 'cp-reduced-motion');
  root?.remove();
  root = null;
  trail = [];
  trailPoints.length = 0;
  visible = false;
}

function syncCapabilities() {
  if (finePointer.matches) enable();
  else disable();
  if (root) document.documentElement.classList.toggle('cp-reduced-motion', reducedMotion.matches);
}

/** Initialise once at application bootstrap. Safe to call again. */
export function initCivicCursor() {
  syncCapabilities();
  finePointer.addEventListener?.('change', syncCapabilities);
  reducedMotion.addEventListener?.('change', syncCapabilities);
}
