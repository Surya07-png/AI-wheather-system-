# CivicPulse Weather-Cloud Cursor

## Design

A compact, premium cursor layer was added without changing the existing layout, colours, typography, or dashboard components.

- Primary symbol: small turquoise-to-white cloud with a soft cyan glow.
- A tiny pulsing dot sits inside the cloud.
- Three low-opacity trail nodes follow the pointer using `requestAnimationFrame` smoothing.
- Buttons and links expand the cloud to `1.17x` and trigger a soft cyan ring pulse.
- Interactive maps transition the cloud into a turquoise location pin.
- Moderate/high/severe flood-risk map areas add a subtle floating water drop.
- Sustainability-oriented content uses a minimal leaf symbol.
- Text fields hide the custom layer and keep the native I-beam.

All icons are inline SVG in `frontend/cursor.js`; no icon library or external asset was added.

## Integration

- `frontend/cursor.js` exports `initCivicCursor()`, called once from `frontend/app.js`.
- `frontend/styles.css` contains the complete cursor styling block; no existing rules were replaced.
- `frontend/map.js` exposes non-invasive `data-flood-risk` state on the map container for moderate/high/severe wards, selected or hovered. It does not touch GeoJSON, ward IDs, Leaflet interactions, markers, or map styling.
- `frontend/citizen.js` marks the environmental report form with `data-cursor="leaf"` via an attribute only.

## Safety

- The cursor root and all descendants use `pointer-events: none`.
- Leaflet drag, zoom, click, tooltips, popups, and marker selection are unaffected.
- Enabled only for `(hover: hover) and (pointer: fine)` devices.
- Touch/mobile devices retain native cursor behaviour.
- `prefers-reduced-motion: reduce` disables trails and keyframe animations and makes pointer tracking immediate.
- Auth cookies, CSRF, CSP, and existing security headers are unchanged.

## Verification

Chrome DevTools checks on `http://localhost:4000`:

- Desktop fine pointer: cursor mounted; `pointer-events: none`.
- Default page: cloud visible, pulse dot animating.
- Button/link: scale `1.17`, `cpRing` pulse active.
- Citizen report form: leaf symbol active; textarea keeps native `cursor: text` while custom layer hides.
- Citizen map picker: pin symbol active; map click detected ward 14 and preserved location confirmation.
- Admin ward map: pin active; selected moderate-risk ward 11 showed `data-flood-risk="moderate"` and the water drop.
- Zoom changed tile zoom `11 -> 12`; drag changed Leaflet map pane transform; 15/15 tiles loaded; 38 privacy-safe complaint markers returned.
- Reduced motion: trail hidden, no cursor keyframes, immediate transform.
- Touch emulation: custom cursor not mounted, native cursor retained.
- No page exceptions.

Screenshots:

- `screenshots/cursor-citizen-default.png`
- `screenshots/cursor-citizen-leaf.png`
- `screenshots/cursor-admin-map.png`
- `screenshots/cursor-mobile-native.png`

Automated checks:

- `npm run build`: passed.
- `npm test`: 7 files, 46 tests passed.
- `docker compose up -d --build`: completed; API and DB healthy.
- Live data unchanged after verification: 4 citizens, 5 users, 7 open reports, 38 total reports, 60 official wards.
