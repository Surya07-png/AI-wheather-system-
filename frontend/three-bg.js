import { esc, levelColor, levelLabel } from './ui.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

let T = null;
let mod = null;
let m3dObserver = null;
let m3dVisible = false;
let rainObserver = null;
let rainVisible = true;
let rainState = null;
let rafId = 0;
let mx = 0;
let my = 0;
let wardsState = [];
let rainLevelMm = 50;

// WebM is tried first where supported; MP4 remains the broad-compatibility
// fallback. Browsers still download only one of these sources.
const VIDEO_SOURCES = [
  { src: 'bg.webm', type: 'video/webm' },
  { src: 'bg.mp4', type: 'video/mp4' },
];

const reducedMotionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
const mobileWidthMq = window.matchMedia('(max-width: 760px)');
const coarsePointerMq = window.matchMedia('(pointer: coarse)');

export function isReducedMotion() {
  return reducedMotionMq.matches;
}

export function isLowPowerDevice() {
  const lowCores =
    typeof navigator.hardwareConcurrency === 'number' &&
    navigator.hardwareConcurrency > 0 &&
    navigator.hardwareConcurrency <= 4;
  return (
    mobileWidthMq.matches ||
    coarsePointerMq.matches ||
    lowCores ||
    reducedMotionMq.matches
  );
}

function syncLiteClass() {
  document.documentElement.classList.toggle('cp-lite', isLowPowerDevice());
}

function playBackgroundVideo(vid) {
  if (document.hidden || !vid) return;
  // Mobile browsers require muted inline playback for autoplay to be allowed.
  vid.muted = true;
  const attempt = vid.play();
  if (attempt && typeof attempt.catch === 'function') {
    // Autoplay can be briefly rejected while sources are still loading; the
    // loadeddata/canplay listeners below retry as soon as playback is possible.
    attempt.catch(() => {});
  }
}

function ensureVideoSources(vid) {
  if (vid.querySelector('source') || vid.getAttribute('src')) return;
  for (const { src, type } of VIDEO_SOURCES) {
    const source = document.createElement('source');
    source.src = src;
    source.type = type;
    vid.appendChild(source);
  }
  vid.load();
}

function watchBackgroundVideo(vid) {
  if (vid.dataset.videoWatched === 'true') return;
  vid.dataset.videoWatched = 'true';

  for (const event of ['loadeddata', 'canplay', 'playing', 'stalled', 'waiting']) {
    vid.addEventListener(event, () => {
      if (vid.paused) playBackgroundVideo(vid);
    });
  }

  // Safety net: the loop attribute handles this, but recover if a browser
  // still fires ended instead of wrapping.
  vid.addEventListener('ended', () => {
    vid.currentTime = 0;
    playBackgroundVideo(vid);
  });

  // With <source> elements the browser already falls through to MP4. This only
  // handles the genuine case where every source failed; the poster stays shown.
  vid.addEventListener('error', () => {
    if (!vid.getAttribute('src')) {
      vid.replaceChildren();
      vid.src = 'bg.mp4';
      vid.load();
      playBackgroundVideo(vid);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && vid.paused) playBackgroundVideo(vid);
  });
}

function syncBackgroundVideo() {
  const vid = document.querySelector('#vid');
  if (!vid) return;
  ensureVideoSources(vid);
  watchBackgroundVideo(vid);
  playBackgroundVideo(vid);
}

function renderTop10WardList(el) {
  if (!el) return;
  el.classList.remove('is-webgl');
  const sorted = [...wardsState].sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0)).slice(0, 10);
  if (!sorted.length) {
    el.innerHTML = '<div class="empty">No ward risk data available yet.</div>';
    return;
  }
  el.innerHTML = `
    <div class="ward-rank-list">
      ${sorted
        .map((w, idx) => {
          const score = Number(w.score ?? 0);
          const color = levelColor(score);
          const name = w.wardName || w.name || `Ward ${idx + 1}`;
          const rain = Number(w.weather?.rainMm24h ?? 0).toFixed(1);
          return `
            <div class="ward-rank-row">
              <div class="ward-rank-head">
                <span><b>#${idx + 1} ${esc(name)}</b></span>
                <span style="color:${color};font-weight:700">${esc(levelLabel(w.level))} · ${score}</span>
              </div>
              <div class="bar"><i style="width:${score}%;background:${color}"></i></div>
              <div class="hint" style="margin-top:4px">24h rain: ${rain} mm · Elev: ${Number(w.elevationM ?? 0)} m</div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

export function disposeWardModel() {
  if (m3dObserver) {
    m3dObserver.disconnect();
    m3dObserver = null;
  }
  m3dVisible = false;
  if (!mod) return;

  try {
    mod.el?.removeEventListener('pointerdown', mod.onDown);
    mod.el?.removeEventListener('pointermove', mod.onMove);
    mod.el?.removeEventListener('pointerup', mod.onUp);
    mod.el?.removeEventListener('pointercancel', mod.onUp);

    mod.sc.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
      for (const m of mats) {
        if (m.map) m.map.dispose();
        m.dispose();
      }
    });
    mod.r.dispose();
    if (typeof mod.r.forceContextLoss === 'function') mod.r.forceContextLoss();
    if (mod.r.domElement?.parentNode) {
      mod.r.domElement.parentNode.removeChild(mod.r.domElement);
    }
  } catch {
    // Ignore disposal errors when DOM already detached
  }
  mod = null;
}

function createWebGLWardModel(el) {
  if (!el || !T || !wardsState.length) return;
  disposeWardModelPreserveObserver();

  el.classList.add('is-webgl');
  const r = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  r.setPixelRatio(1);
  el.innerHTML = '';
  el.appendChild(r.domElement);

  const sc = new T.Scene();
  const cam = new T.PerspectiveCamera(42, 1, 0.1, 60);
  sc.add(new T.AmbientLight(0xffffff, 0.9));
  const dl = new T.DirectionalLight(0xffffff, 1.6);
  dl.position.set(4, 8, 5);
  sc.add(dl);

  const g = new T.Group();
  sc.add(g);

  // Render top 16 highest-risk wards in a clean 4x4 grid so 60 wards never overload GPU
  const topWards = [...wardsState].sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0)).slice(0, 16);

  const gnd = new T.Mesh(
    new T.BoxGeometry(10.4, 0.1, 10.4),
    new T.MeshStandardMaterial({ color: 0x14303a }),
  );
  gnd.position.y = -0.05;
  g.add(gnd);

  const water = new T.Mesh(
    new T.BoxGeometry(10.4, 0.04, 10.4),
    new T.MeshStandardMaterial({
      color: 0x3b9cff,
      transparent: true,
      opacity: 0.4,
      roughness: 0.2,
    }),
  );
  g.add(water);

  const cols = topWards.map((w, i) => {
    const x = ((i % 4) - 1.5) * 2.3;
    const z = (Math.floor(i / 4) - 1.5) * 2.3;
    const elev = Number(w.elevationM ?? 5);
    const bh = 0.15 + Math.min(14, elev) * 0.07;
    const base = new T.Mesh(
      new T.BoxGeometry(1.6, bh, 1.6),
      new T.MeshStandardMaterial({ color: 0x2a4a57 }),
    );
    base.position.set(x, bh / 2, z);
    g.add(base);

    const col = new T.Mesh(
      new T.BoxGeometry(0.85, 1, 0.85),
      new T.MeshStandardMaterial({ color: 0x2dd4bf }),
    );
    col.position.set(x, 0, z);
    g.add(col);

    const cn = document.createElement('canvas');
    cn.width = 256;
    cn.height = 64;
    const c2 = cn.getContext('2d');
    c2.font = '700 22px Inter, system-ui, sans-serif';
    c2.fillStyle = '#ffffff';
    c2.textAlign = 'center';
    const shortName = String(w.wardName || w.name || `Ward ${i + 1}`).split(' (')[0].slice(0, 18);
    c2.fillText(shortName, 128, 42);

    const tex = new T.CanvasTexture(cn);
    const sp = new T.Sprite(
      new T.SpriteMaterial({
        map: tex,
        transparent: true,
        depthTest: false,
      }),
    );
    sp.scale.set(2, 0.5, 1);
    sp.position.set(x, 2, z);
    g.add(sp);

    return { wardId: w.id ?? w.wardId, bh, col, sp, h: 0.3 };
  });

  const st = { rx: 0.62, ry: 0.5, drag: false, lx: 0, ly: 0 };
  const onDown = (e) => {
    st.drag = true;
    st.lx = e.clientX;
    st.ly = e.clientY;
    el.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    if (!st.drag) return;
    st.ry += (e.clientX - st.lx) * 0.01;
    st.rx = clamp(st.rx + (e.clientY - st.ly) * 0.006, 0.15, 1.2);
    st.lx = e.clientX;
    st.ly = e.clientY;
  };
  const onUp = () => {
    st.drag = false;
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', onUp);

  mod = { r, sc, cam, g, water, cols, el, st, w: 0, h: 0, onDown, onMove, onUp };
}

function disposeWardModelPreserveObserver() {
  if (!mod) return;
  const savedObserver = m3dObserver;
  const savedVisible = m3dVisible;
  m3dObserver = null;
  disposeWardModel();
  m3dObserver = savedObserver;
  m3dVisible = savedVisible;
}

export function updateThreeData({ wards = [], rainMm = 50 }) {
  if (Array.isArray(wards) && wards.length) {
    wardsState = wards;
  }
  if (typeof rainMm === 'number' && !Number.isNaN(rainMm)) {
    rainLevelMm = clamp(rainMm, 0, 250);
  }
  const el = document.querySelector('#m3d');
  if (el && isLowPowerDevice()) {
    renderTop10WardList(el);
  }
}

export function mountWardModel() {
  disposeWardModel();
  const el = document.querySelector('#m3d');
  if (!el || !wardsState.length) return;

  if (isLowPowerDevice()) {
    renderTop10WardList(el);
    return;
  }

  // Lazy-mount WebGL ward model only when visible in viewport
  if ('IntersectionObserver' in window) {
    m3dObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        m3dVisible = entry.isIntersecting;
        if (m3dVisible && !mod && T) {
          createWebGLWardModel(el);
          scheduleLoop();
        }
      },
      { threshold: 0.05 },
    );
    m3dObserver.observe(el);
  } else {
    m3dVisible = true;
    if (T) {
      createWebGLWardModel(el);
      scheduleLoop();
    }
  }
}

function initRainScene() {
  const cv = document.querySelector('#rain');
  if (!cv || !T || isReducedMotion()) {
    if (cv) cv.style.display = 'none';
    return;
  }
  cv.style.display = 'block';

  const lite = isLowPowerDevice();
  const r = new T.WebGLRenderer({
    canvas: cv,
    alpha: true,
    antialias: !lite,
    powerPreference: 'low-power',
  });
  r.setPixelRatio(1);
  const sc = new T.Scene();
  const cam = new T.PerspectiveCamera(60, 1, 0.1, 100);
  cam.position.z = 6;

  // Reduce rain particles to <= 250 lines on phones / low-power devices
  const NR = lite ? 240 : 1200;
  const pos = new Float32Array(NR * 6);
  const Y = new Float32Array(NR);
  const L = new Float32Array(NR);
  const SP = new Float32Array(NR);

  for (let i = 0; i < NR; i++) {
    const x = (Math.random() - 0.5) * 34;
    const z = (Math.random() - 0.5) * 20 - 2;
    Y[i] = Math.random() * 18 - 9;
    L[i] = 0.35 + Math.random() * 0.5;
    SP[i] = 0.7 + Math.random() * 0.6;
    pos[i * 6] = x;
    pos[i * 6 + 2] = z;
    pos[i * 6 + 3] = x + L[i] * 0.12;
    pos[i * 6 + 5] = z;
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(pos, 3));
  const mat = new T.LineBasicMaterial({ color: 0xbfe8ff, transparent: true, opacity: 0.28 });
  sc.add(new T.LineSegments(geo, mat));

  const size = () => {
    r.setSize(window.innerWidth, window.innerHeight, false);
    cam.aspect = window.innerWidth / window.innerHeight;
    cam.updateProjectionMatrix();
  };
  size();
  window.addEventListener('resize', size, { passive: true });

  if ('IntersectionObserver' in window) {
    rainObserver = new IntersectionObserver(
      (entries) => {
        rainVisible = entries[0]?.isIntersecting ?? true;
        if (rainVisible && !document.hidden) scheduleLoop();
      },
      { threshold: 0 },
    );
    rainObserver.observe(cv);
  }

  rainState = { cv, r, sc, cam, NR, pos, Y, L, SP, geo, mat };
  scheduleLoop();
}

let lastFrameTime = 0;
let lastSimTime = performance.now();

function scheduleLoop() {
  if (rafId) return;
  if (document.hidden || (!rainVisible && !m3dVisible)) return;
  rafId = requestAnimationFrame(tick);
}

function tick(t) {
  rafId = 0;
  if (document.hidden || (!rainVisible && !m3dVisible)) return;

  // Limit framerate (~30fps across devices, saves battery & avoids phone GPU lockups)
  const minInterval = isLowPowerDevice() ? 40 : 32;
  if (t - lastFrameTime < minInterval) {
    rafId = requestAnimationFrame(tick);
    return;
  }
  lastFrameTime = t;

  const dt = Math.min(0.05, (t - lastSimTime) / 1000);
  lastSimTime = t;

  if (rainState && rainVisible && !isReducedMotion() && !isLowPowerDevice()) {
    const { r, sc, cam, NR, pos, Y, L, SP, geo, mat } = rainState;
    const k = clamp(0.2 + (rainLevelMm / 200) * 0.8, 0.2, 1);
    const n = Math.floor(NR * k);
    const sf = 9 + k * 16;
    geo.setDrawRange(0, n * 2);
    mat.opacity = 0.16 + k * 0.28;

    for (let i = 0; i < n; i++) {
      let y = Y[i] - SP[i] * sf * dt;
      if (y < -9) y += 18;
      Y[i] = y;
      pos[i * 6 + 1] = y;
      pos[i * 6 + 4] = y + L[i];
    }
    geo.attributes.position.needsUpdate = true;
    cam.position.x += (mx * 0.8 - cam.position.x) * 0.05;
    cam.position.y += (-my * 0.5 - cam.position.y) * 0.05;
    cam.lookAt(0, 0, 0);
    r.render(sc, cam);
  }

  const m = mod;
  if (m && m.el.isConnected && m3dVisible) {
    const w = m.el.clientWidth;
    const h = m.el.clientHeight;
    if (w && h && (m.w !== w || m.h !== h)) {
      m.r.setSize(w, h, false);
      m.cam.aspect = w / h;
      m.cam.updateProjectionMatrix();
      m.w = w;
      m.h = h;
    }
    if (!m.st.drag && !isReducedMotion()) m.st.ry += dt * 0.12;
    m.g.rotation.y = m.st.ry;
    m.cam.position.set(0, Math.sin(m.st.rx) * 14, Math.cos(m.st.rx) * 14);
    m.cam.lookAt(0, 0.8, 0);
    m.water.position.y = 0.1 + clamp(rainLevelMm / 200, 0, 1.1) * 1.3 + Math.sin(t / 700) * 0.02;

    m.cols.forEach((c) => {
      const wObj = wardsState.find((x) => (x.id ?? x.wardId) === c.wardId);
      const rk = Number(wObj?.score ?? 20);
      const tg = (rk / 100) * 2.4 + 0.15;
      c.h += (tg - c.h) * 0.12;
      c.col.scale.y = c.h;
      c.col.position.y = c.bh + c.h / 2;
      c.col.material.color.set(levelColor(rk));
      c.sp.position.y = c.bh + c.h + 0.45;
    });
    m.r.render(m.sc, m.cam);
  }

  rafId = requestAnimationFrame(tick);
}

export function initThreeBackground() {
  syncLiteClass();
  syncBackgroundVideo();
  const initialRainCanvas = document.querySelector('#rain');
  if (initialRainCanvas && isLowPowerDevice()) initialRainCanvas.style.display = 'none';

  const onCapabilitiesChange = () => {
    syncLiteClass();
    syncBackgroundVideo();
    const rainCanvas = document.querySelector('#rain');
    if (rainCanvas) rainCanvas.style.display = isLowPowerDevice() ? 'none' : 'block';
    const el = document.querySelector('#m3d');
    if (el && wardsState.length) mountWardModel();
  };

  mobileWidthMq.addEventListener?.('change', onCapabilitiesChange);
  coarsePointerMq.addEventListener?.('change', onCapabilitiesChange);
  reducedMotionMq.addEventListener?.('change', onCapabilitiesChange);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      lastSimTime = performance.now();
      scheduleLoop();
    } else if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  });

  window.addEventListener('pagehide', () => {
    disposeWardModel();
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  });

  if (!isLowPowerDevice()) {
    document.addEventListener(
      'pointermove',
      (e) => {
        mx = (e.clientX / window.innerWidth) * 2 - 1;
        my = (e.clientY / window.innerHeight) * 2 - 1;
        const s = document.documentElement.style;
        s.setProperty('--px', mx.toFixed(3));
        s.setProperty('--py', my.toFixed(3));
      },
      { passive: true },
    );
  }

  // Do not block initial render on Three.js CDN; skip Three.js completely on reduced-motion
  if (isReducedMotion()) return;

  const loadThree = () => {
    import('three')
      .then((m) => {
        T = m;
        initRainScene();
        const el = document.querySelector('#m3d');
        if (el && !isLowPowerDevice() && m3dVisible) {
          createWebGLWardModel(el);
          scheduleLoop();
        }
      })
      .catch(() => {
        // Fallback works cleanly without WebGL
      });
  };

  // Phones, coarse pointers, low-core devices and reduced-motion users still
  // get the looping background video, but never download or run Three.js.
  if (isLowPowerDevice()) return;

  loadThree();
}
