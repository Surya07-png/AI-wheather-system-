# CivicPulse real GIS map implementation report

Date: 2026-12-18  
Location: Mangaluru, Karnataka, India

## 1. GIS data source and license

- Authority: Karnataka Geographic Information System (KGIS), Karnataka Space Technology Centre / KSRSAC.
- Download page: <https://kgis.ksrsac.in/kgis/downloads.aspx>
- Downloaded archive: `2404_MANGALURU.zip`
- Direct source: <https://kgis.ksrsac.in/kgisdocuments/PDF_KML_SHP/Ward/Shapefiles/2404_MANGALURU.zip>
- Retrieved: 2026-12-18
- Source SHA-256: `A2120B07235D01DB0537004A6D5BD8F379F4248CE2DDC4458E47B0CCC5048864`
- Verification: KGIS town code `2404 MANGALURU` was confirmed through the KGIS `BindDistrict_Urban` endpoint used by the official download UI. The Shapefile contains 60 rows, all with `KGISTownCo=2404`, `KGISWardNo` 1–60, 60 unique names, and populated LGD ward codes.
- Conversion: UTM Zone 43N / WGS84 coordinates were transformed to CRS84 / WGS84 longitude–latitude with `proj4` and rounded to 7 decimals. No geometry was simplified, invented, or approximated.
- License / reuse: KGIS pages state the data was developed with Government of Karnataka budget and warn against misuse or leakage. No explicit open-data license was found. Treat redistribution and commercial reuse as restricted. This project uses the boundaries only in an internal civic prototype and attributes KGIS / KSRSAC in the map and provenance file.
- OpenStreetMap map tiles: canonical `https://tile.openstreetmap.org/{z}/{x}/{y}.png` with OSM attribution retained. CSP allows only `self`, data/blob images, and the configured tile origin (standard OSM by default).

## 2. Verified wards imported

- **60 verified MCC wards** (`wardNo` 1–60), each as a separate GeoJSON feature.
- 60 unique KGIS ward codes and 60 unique official names.
- GeoJSON validation: 61 rings, 13,152 coordinate points, 0 invalid/unclosed rings.
- Bounding box: `74.784748, 12.828695` to `74.923319, 13.033630`.
- Sample point-in-polygon checks:
  - Ward 11 centroid -> ward 11 `PANAMBUR`.
  - `12.89086, 74.84571` -> ward 31 `BEJAI`.
  - Mumbai sample `19.0760, 72.8777` -> outside MCC (no ward).

## 3. GeoJSON file location

- Version-controlled asset: `backend/data/gis/mangaluru-wards.geojson`
- Provenance and limits: `backend/data/gis/SOURCE.md`
- Backend loader/validator: `backend/src/services/geo/mccWards.ts`
- Public map endpoint: `GET /api/v1/wards/geojson`
- Server-side lookup endpoint: `GET /api/v1/wards/lookup?lat=...&lng=...`
- Public non-personal aggregates: `GET /api/v1/wards/map/stats`

## 4. Screenshots

Working map screenshots are in `screenshots/`:

- `screenshots/citizen-ward-map.png` — citizen home map, desktop.
- `screenshots/citizen-ward-map-mobile.png` — citizen home map, 390×844 mobile.
- `screenshots/admin-risk-map.png` — admin risk/complaint map, desktop.
- `screenshots/admin-risk-map-mobile.png` — admin risk/complaint map, 390×844 mobile.

Headless browser verification at capture time:

- Desktop: 15/15 OSM tiles loaded, canvas renderer active, 503,225 painted canvas pixels, side panel showed `31 · BEJAI`, no page exceptions, no horizontal overflow.
- Mobile: 9/9 OSM tiles loaded, canvas renderer active, 164,642 painted canvas pixels, side panel showed `31 · BEJAI`, no page exceptions, no horizontal overflow.

## 5. Files changed

### GIS data and provenance

- `backend/data/gis/mangaluru-wards.geojson` (new)
- `backend/data/gis/SOURCE.md` (new)

### Database and seeding

- `backend/prisma/schema.prisma`
- `backend/prisma/schema.sqlite.prisma`
- `backend/prisma/migrations/20261218000000_add_official_ward_boundaries/migration.sql` (new)
- `backend/prisma/seed.ts`

### Backend services and routes

- `backend/src/services/geo/mccWards.ts` (new)
- `backend/src/services/geo/mapStats.ts` (new)
- `backend/src/services/risk/riskEngine.ts`
- `backend/src/services/risk/riskModel.ts`
- `backend/src/modules/wards/wards.routes.ts`
- `backend/src/modules/auth/auth.routes.ts`
- `backend/src/modules/reports/reports.routes.ts`
- `backend/src/modules/reports/reports.schemas.ts`
- `backend/src/modules/reports/me.routes.ts`
- `backend/src/modules/admin/reports.routes.ts`
- `backend/src/modules/admin/risk.routes.ts`
- `backend/src/config/env.ts`
- `backend/src/config/swagger.ts`
- `backend/src/app.ts` (CSP)

### Frontend

- `frontend/index.html`
- `frontend/map.js` (new)
- `frontend/citizen.js`
- `frontend/admin.js`
- `frontend/styles.css`
- `frontend/vendor/leaflet/` (local Leaflet 1.9.4 assets and license)

### Tests

- `backend/tests/gis.wards.test.ts` (new)
- `backend/tests/phase2.reports.test.ts`
- `backend/tests/phase4.admin.test.ts`
- `backend/tests/phase5.frontend.test.ts`

`docker-compose.yml` and all Docker volumes were left unchanged.

## 6. Test and deployment results

- `npm run build`: passed.
- `npm test`: 7 files passed, 45 tests passed.
- GeoJSON validation: 60 features, 60 unique ward numbers, 60 unique KGIS codes, 0 bad rings.
- Point-in-polygon, report creation with coordinates, outside-city rejection, admin filters, map stats, and privacy-safe marker feed are covered by tests and live API checks.
- `docker compose up -d --build`: completed successfully.
- Containers: `civicpulse-api-1` healthy, `civicpulse-db-1` healthy.
- `http://localhost:4000`: HTTP 200; `/healthz`: HTTP 200.
- Live API checks: 60 official wards, 60-feature GeoJSON with provenance, successful ward lookup, 60 ward map-stat items (38 total / 7 open / 21 resolved), 16 privacy-safe admin markers, severity filter working, CSRF cookie/header flow intact.
- Sensitive log scan: 0 credential/hash matches.
- Data preservation: citizens 4, users 5, open reports 7, total reports 38 before and after. Seven legacy ward rows were reused for their matching KGIS wards and the legacy `Ullal (Riverside)` row was retained as non-official; no citizen/report data was deleted or duplicated.

## 7. Tile provider and Referrer-Policy fix

- Cause of the OSM 403 tiles: Helmet's default `Referrer-Policy: no-referrer` prevented the browser from sending a `Referer` header on cross-origin tile requests, so OSM could not identify the calling application.
- Fix: `backend/src/app.ts` now sets `Referrer-Policy: strict-origin-when-cross-origin`; all other Helmet defaults and security headers remain enabled.
- Default tile URL is the canonical `https://tile.openstreetmap.org/{z}/{x}/{y}.png`. The deprecated `a/b/c.tile.openstreetmap.org` subdomains were removed from both the Leaflet layer and CSP.
- Tile requests use `updateWhenIdle: true`, `updateWhenZooming: false`, `keepBuffer: 2`, and no preloading/bulk downloading.
- Optional alternative provider: set `MAP_TILE_URL` and `MAP_TILE_ATTRIBUTION` in `.env`. The backend validates HTTPS, exposes the template at `/config.js`, and narrows CSP to that origin. No API key is bundled; any provider key must be configured by the operator under that provider's client-side terms.
- KGIS boundary attribution is always appended separately from the tile provider attribution.

Verification after the fix (Chrome DevTools Network capture):

- HTTP response header: `Referrer-Policy: strict-origin-when-cross-origin`.
- CSP `img-src` tile source: `https://tile.openstreetmap.org` only.
- Runtime config tile URL: `https://tile.openstreetmap.org/{z}/{x}/{y}.png`.
- 69/69 tile responses returned HTTP 200 from `tile.openstreetmap.org`; 0 failures and 0 error tiles.
- Every tile request carried `Referer: http://localhost:4000/`; no Referer was manually injected or proxied.
- Initial load, two zoom-ins, pan, zoom-out, ward selection (`31 · BEJAI`), and 38 privacy-safe admin markers all worked; no page exceptions.

## 8. Remaining limitations

- KGIS does not publish an explicit open-data license; redistribution/commercial reuse needs separate permission. The asset is attributed and used only for this prototype.
- KGIS ward names are official source labels but may differ from popular/election/neighbourhood names. An authoritative current delimitation gazette was not retrievable during this work, so currency is asserted only against the 2026-12-18 KGIS download that matches the 60-ward MCC structure.
- OSM tile imagery requires network access to `tile.openstreetmap.org`; only Leaflet library assets are local.
- Risk scores, population, elevation, complaint data, and simulation scenarios remain application data, not official KGIS attributes. Simulated mode is labelled in both the UI and API responses.
- Point-in-polygon accuracy is limited by the vertex fidelity of the source Shapefile; no simplification was applied, and future authoritative delimitation changes require replacing the versioned GeoJSON asset.
