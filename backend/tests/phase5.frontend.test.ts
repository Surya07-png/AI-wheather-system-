import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { loginAgent, resetTestDb } from './helpers.js';

let app: ReturnType<(typeof import('../src/app.js'))['createApp']>;
let prisma: (typeof import('../src/db/prisma.js'))['prisma'];

beforeAll(async () => {
  await resetTestDb();
  const appMod = await import('../src/app.js');
  const dbMod = await import('../src/db/prisma.js');
  app = appMod.createApp();
  prisma = dbMod.prisma;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('Phase 5 — Frontend Static Assets, ES Modules & Supporting APIs', () => {
  it('serves frontend HTML, CSS, config.js, and ES modules cleanly with no localStorage state usage', async () => {
    const htmlRes = await request(app).get('/');
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.text).toContain('CivicPulse');
    expect(htmlRes.text).toContain('styles.css');
    expect(htmlRes.text).toContain('app.js');
    expect(htmlRes.text).toMatch(/<video[^>]*\bpreload="auto"/);
    // Exactly one real video background element; poster is its fallback only.
    expect(htmlRes.text.match(/<video\b/g) || []).toHaveLength(1);
    expect(htmlRes.text).not.toMatch(/<img[^>]+poster\.jpg/);

    const cssRes = await request(app).get('/styles.css');
    expect(cssRes.status).toBe(200);

    const mp4Res = await request(app).head('/bg.mp4');
    expect(mp4Res.status).toBe(200);
    expect(mp4Res.headers['content-type']).toContain('video/mp4');
    const webmRes = await request(app).head('/bg.webm');
    expect(webmRes.status).toBe(200);
    expect(webmRes.headers['content-type']).toContain('video/webm');

    const jsFiles = [
      'config.js',
      'api.js',
      'ui.js',
      'three-bg.js',
      'cursor.js',
      'map.js',
      'citizen.js',
      'admin.js',
      'app.js',
    ];
    for (const file of jsFiles) {
      const res = await request(app).get(`/${file}`);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('localStorage');
      expect(res.text).not.toContain('sessionStorage');
    }

    const frontendDir = path.resolve(process.cwd(), '..', 'frontend');
    expect(fs.existsSync(path.join(frontendDir, 'bg.mp4'))).toBe(true);
    expect(fs.existsSync(path.join(frontendDir, 'bg.webm'))).toBe(true);
    expect(fs.existsSync(path.join(frontendDir, 'poster.jpg'))).toBe(true);
    expect(fs.existsSync(path.join(frontendDir, 'vendor', 'leaflet', 'leaflet.js'))).toBe(true);
    expect(fs.existsSync(path.join(frontendDir, 'vendor', 'leaflet', 'leaflet.css'))).toBe(true);

    const css = fs.readFileSync(path.join(frontendDir, 'styles.css'), 'utf8');
    expect(css).toContain('.cp-cursor');
    expect(css).toContain('pointer-events: none');
    const cursorJs = fs.readFileSync(path.join(frontendDir, 'cursor.js'), 'utf8');
    expect(cursorJs).toContain('(hover: hover) and (pointer: fine)');
    expect(cursorJs).toContain('prefers-reduced-motion');
    expect(cursorJs).toContain('requestAnimationFrame');
    expect(cursorJs).toContain('data-flood-risk="moderate"');
    expect(cursorJs).toContain('cp-icon-cloud');
    expect(cursorJs).toContain('cp-icon-pin');
    expect(cursorJs).toContain('cp-icon-leaf');
    expect(cursorJs).toContain('cp-icon-drop');

    const threeBgJs = fs.readFileSync(path.join(frontendDir, 'three-bg.js'), 'utf8');
    expect(threeBgJs).toContain("'bg.webm'");
    expect(threeBgJs).toContain("'bg.mp4'");
    expect(threeBgJs).toContain("type: 'video/webm'");
    expect(threeBgJs).toContain("type: 'video/mp4'");
    expect(threeBgJs).toContain('vid.load()');
    expect(threeBgJs).toContain('loadeddata');
    expect(threeBgJs).toContain('visibilitychange');
    expect(threeBgJs).toContain('playBackgroundVideo(vid)');
    expect(threeBgJs).toContain('vid.muted = true;');
    expect(threeBgJs).not.toContain('if (isLowPowerDevice()) {\n    vid.pause();');
    expect(threeBgJs).not.toContain('vid.pause()');
    expect(threeBgJs).not.toMatch(/addEventListener\(\s*['"]scroll['"]/);
  });

  it('keeps mobile layouts responsive and phones lightweight', async () => {
    const frontendDir = path.resolve(process.cwd(), '..', 'frontend');
    const html = fs.readFileSync(path.join(frontendDir, 'index.html'), 'utf8');
    const css = fs.readFileSync(path.join(frontendDir, 'styles.css'), 'utf8');
    const app = fs.readFileSync(path.join(frontendDir, 'app.js'), 'utf8');
    const three = fs.readFileSync(path.join(frontendDir, 'three-bg.js'), 'utf8');
    const citizen = fs.readFileSync(path.join(frontendDir, 'citizen.js'), 'utf8');
    const admin = fs.readFileSync(path.join(frontendDir, 'admin.js'), 'utf8');

    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">');
    expect(html).toMatch(/<video[^>]*\bautoplay\b/);
    expect(html).toMatch(/<video[^>]*\bmuted\b/);
    expect(html).toMatch(/<video[^>]*\bloop\b/);
    expect(html).toMatch(/<video[^>]*\bplaysinline\b/);
    expect(css).toContain('@media (max-width: 760px)');
    expect(css).toContain('overflow-x: hidden');
    expect(css).toContain('min-height: 44px');
    expect(css).toContain('grid-template-columns: 1fr');
    expect(css).toContain('#rain { display: none !important; }');
    expect(css).toContain('#vid, #shade, #rain { position: fixed; inset: 0; width: 100%; height: 100%; }');
    expect(css).toContain('#vid { object-fit: cover; z-index: -3; display: block; }');
    // No second poster/screenshot layer behind or below the fixed video.
    expect(css).toMatch(/body\s*\{[^}]*background:\s*none;/);
    expect(css).not.toMatch(/body\s*\{[^}]*url\(["']?poster\.jpg/);

    // The original desktop composition is restored, not replaced by phone styling.
    expect(css).toContain('--card: rgba(8, 28, 36, 0.58);');
    expect(css).toContain('--mute: rgba(233, 245, 243, 0.58);');
    expect(css).toContain('grid-template-columns: 1.1fr 1fr;');
    expect(css).toContain('grid-template-columns: 200px 1fr;');
    expect(css).toContain('width: min(420px, calc(100% - 32px));');
    expect(css).toContain('font-size: clamp(46px, 7vw, 96px);');
    expect(css).toContain(
      'linear-gradient(90deg, rgba(3, 10, 14, 0.82), rgba(3, 10, 14, 0.36) 55%, rgba(3, 10, 14, 0.66))',
    );
    expect(css).toContain('backdrop-filter: blur(16px) saturate(1.3);');
    expect(css).not.toContain('@media (min-width: 761px) and (hover: hover) and (pointer: fine)');
    expect(css).not.toContain('html:not(.cp-lite) #vid { display: block; }');

    expect(app).toContain("import('./admin.js')");
    expect(app).toContain("import('./citizen.js')");
    expect(three).toContain('isLowPowerDevice()');
    expect(three).toContain('r.setPixelRatio(1)');
    expect(three).toContain('requestAnimationFrame');
    expect(three).toContain('IntersectionObserver');
    expect(three).toContain('renderTop10WardList');
    expect(three).toContain('.slice(0, 10)');
    expect(three).toContain('forceContextLoss');

    expect(citizen).toContain('Clear before the request starts');
    expect(citizen).not.toContain('if (confirm && clearConfirmation) confirm.checked = false;');
    expect(citizen).toContain('accept="image/*" capture="environment"');
    expect(citizen).toContain('Use my location');
    expect(citizen).toContain('Location error.');
    expect(citizen).toContain('loading="lazy"');
    expect(admin).toContain('loading="lazy"');
  });

  it('uses policy-compliant referrer and CSP headers for map tiles', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');

    const csp = String(res.headers['content-security-policy'] || '');
    expect(csp).toContain('img-src');
    expect(csp).toContain('https://tile.openstreetmap.org');
    expect(csp).not.toContain('https://a.tile.openstreetmap.org');
    expect(csp).not.toContain('https://b.tile.openstreetmap.org');
    expect(csp).not.toContain('https://c.tile.openstreetmap.org');

    const configRes = await request(app).get('/config.js');
    expect(configRes.status).toBe(200);
    expect(configRes.text).toContain('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(configRes.text).toContain('TILE_ATTRIBUTION');
  });

  it('serves public /auth/wards for signup and admin-only /admin/settings', async () => {
    const wardsRes = await request(app).get('/api/v1/auth/wards');
    expect(wardsRes.status).toBe(200);
    expect(wardsRes.body.items).toHaveLength(60);
    expect(wardsRes.body.items[0]).toHaveProperty('wardNo', 1);

    const cit = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    expect((await cit.agent.get('/api/v1/admin/settings')).status).toBe(403);

    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const settingsRes = await adm.agent.get('/api/v1/admin/settings');
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.timezone).toBe('Asia/Kolkata');
    expect(settingsRes.body.riskModel).toBeTruthy();
  });
});
