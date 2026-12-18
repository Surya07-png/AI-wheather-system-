import fs from 'node:fs';
import path from 'node:path';

export interface MccWardProperties {
  wardNo: number;
  wardName: string;
  kgisWardId: number;
  kgisWardCode: string;
  lgdWardCode: number;
  kgisTownCode: string;
  source: string;
}

type Ring = number[][];
type PolygonCoordinates = Ring[];
type MultiPolygonCoordinates = PolygonCoordinates[];

type WardGeometry =
  | { type: 'Polygon'; coordinates: PolygonCoordinates }
  | { type: 'MultiPolygon'; coordinates: MultiPolygonCoordinates };

interface WardFeature {
  type: 'Feature';
  id: number;
  properties: MccWardProperties;
  geometry: WardGeometry;
}

interface WardFeatureCollection {
  type: 'FeatureCollection';
  name: string;
  crs?: unknown;
  metadata?: Record<string, unknown>;
  features: WardFeature[];
}

export interface MccWard extends MccWardProperties {
  centroid: { lat: number; lng: number };
  bbox: [number, number, number, number];
}

function resolveGeoJsonPath(): string {
  if (process.env.MCC_WARDS_GEOJSON) return path.resolve(process.env.MCC_WARDS_GEOJSON);
  const candidates = [
    path.resolve(process.cwd(), 'data', 'gis', 'mangaluru-wards.geojson'),
    path.resolve(process.cwd(), 'backend', 'data', 'gis', 'mangaluru-wards.geojson'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    'Verified MCC ward GeoJSON not found. Expected backend/data/gis/mangaluru-wards.geojson.',
  );
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Invalid MCC ward GeoJSON: ${message}`);
}

function ringsOf(geometry: WardGeometry): Ring[] {
  return geometry.type === 'Polygon' ? geometry.coordinates : geometry.coordinates.flat();
}

function bboxOf(geometry: WardGeometry): [number, number, number, number] {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const ring of ringsOf(geometry)) {
    for (const [lng, lat] of ring) {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        throw new Error('Invalid MCC ward GeoJSON: non-finite coordinate');
      }
      minLng = Math.min(minLng, lng);
      minLat = Math.min(minLat, lat);
      maxLng = Math.max(maxLng, lng);
      maxLat = Math.max(maxLat, lat);
    }
  }
  return [minLng, minLat, maxLng, maxLat];
}

function centroidOf(geometry: WardGeometry): { lat: number; lng: number } {
  // Use the largest outer ring and the standard area-weighted polygon centroid.
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let best = polygons[0][0];
  let bestArea = -1;
  for (const polygon of polygons) {
    const ring = polygon[0];
    let area2 = 0;
    for (let i = 0; i < ring.length - 1; i += 1) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[i + 1];
      area2 += x1 * y2 - x2 * y1;
    }
    const area = Math.abs(area2 / 2);
    if (area > bestArea) {
      bestArea = area;
      best = ring;
    }
  }

  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < best.length - 1; i += 1) {
    const [x1, y1] = best[i];
    const [x2, y2] = best[i + 1];
    const cross = x1 * y2 - x2 * y1;
    area2 += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(area2) < 1e-12) {
    const avg = best.reduce((acc, [x, y]) => [acc[0] + x, acc[1] + y], [0, 0]);
    return { lng: avg[0] / best.length, lat: avg[1] / best.length };
  }
  return { lng: cx / (3 * area2), lat: cy / (3 * area2) };
}

function validateCollection(input: unknown): WardFeatureCollection {
  assert(input && typeof input === 'object', 'root must be an object');
  const collection = input as WardFeatureCollection;
  assert(collection.type === 'FeatureCollection', 'root type must be FeatureCollection');
  assert(Array.isArray(collection.features), 'features must be an array');
  assert(collection.features.length === 60, `expected 60 features, got ${collection.features.length}`);

  const numbers = new Set<number>();
  const names = new Set<string>();
  for (const feature of collection.features) {
    assert(feature.type === 'Feature', 'feature type must be Feature');
    const p = feature.properties;
    assert(p && typeof p === 'object', 'feature properties missing');
    assert(Number.isInteger(p.wardNo) && p.wardNo >= 1 && p.wardNo <= 60, `bad wardNo ${p.wardNo}`);
    assert(!numbers.has(p.wardNo), `duplicate wardNo ${p.wardNo}`);
    assert(typeof p.wardName === 'string' && p.wardName.length > 0, `bad wardName for ${p.wardNo}`);
    assert(!names.has(p.wardName), `duplicate wardName ${p.wardName}`);
    numbers.add(p.wardNo);
    names.add(p.wardName);
    assert(
      feature.geometry?.type === 'Polygon' || feature.geometry?.type === 'MultiPolygon',
      `bad geometry for ward ${p.wardNo}`,
    );
    for (const ring of ringsOf(feature.geometry)) {
      assert(ring.length >= 4, `ring too short for ward ${p.wardNo}`);
      const first = ring[0];
      const last = ring[ring.length - 1];
      assert(first[0] === last[0] && first[1] === last[1], `ring not closed for ward ${p.wardNo}`);
    }
    bboxOf(feature.geometry);
  }
  return collection;
}

const rawCollection = JSON.parse(fs.readFileSync(resolveGeoJsonPath(), 'utf8')) as unknown;
const collection = validateCollection(rawCollection);

export const geoJsonPath = resolveGeoJsonPath();
export const geoJsonMetadata: Record<string, unknown> = collection.metadata ?? {};

const wards: MccWard[] = collection.features.map((feature) => ({
  wardNo: feature.properties.wardNo,
  wardName: feature.properties.wardName,
  kgisWardId: feature.properties.kgisWardId,
  kgisWardCode: feature.properties.kgisWardCode,
  lgdWardCode: feature.properties.lgdWardCode,
  kgisTownCode: feature.properties.kgisTownCode,
  source: feature.properties.source,
  centroid: centroidOf(feature.geometry),
  bbox: bboxOf(feature.geometry),
}));

function pointInRing(lng: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = yi > lat !== yj > lat;
    if (crosses && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInGeometry(lng: number, lat: number, geometry: WardGeometry): boolean {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const polygon of polygons) {
    if (!pointInRing(lng, lat, polygon[0])) continue;
    const inHole = polygon.slice(1).some((hole) => pointInRing(lng, lat, hole));
    if (!inHole) return true;
  }
  return false;
}

export function isValidReportPoint(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** Server-side authoritative ward lookup. Frontend ward ids are never trusted. */
export function findWardByPoint(lat: number, lng: number): MccWard | null {
  if (!isValidReportPoint(lat, lng)) return null;
  for (const feature of collection.features) {
    const ward = wards.find((w) => w.wardNo === feature.properties.wardNo)!;
    const [minLng, minLat, maxLng, maxLat] = ward.bbox;
    if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) continue;
    if (pointInGeometry(lng, lat, feature.geometry)) return { ...ward };
  }
  return null;
}

export function findWardByNumber(wardNo: number): MccWard | null {
  return wards.find((w) => w.wardNo === wardNo) ?? null;
}

export function listOfficialWards(): MccWard[] {
  return wards.map((w) => ({ ...w }));
}

/** Safe for the browser: geometry plus non-personal boundary metadata only. */
export function getPublicGeoJson(): WardFeatureCollection {
  return {
    type: 'FeatureCollection',
    name: collection.name,
    crs: collection.crs,
    metadata: geoJsonMetadata,
    features: collection.features.map((feature) => ({
      type: 'Feature',
      id: feature.id,
      properties: { ...feature.properties },
      geometry: feature.geometry,
    })),
  };
}
