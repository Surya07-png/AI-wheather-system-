import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate } from '../../middleware/auth.js';
import { validateParams, validateQuery } from '../../middleware/validate.js';
import { getPublicWardMapStats } from '../../services/geo/mapStats.js';
import { findWardByPoint, getPublicGeoJson } from '../../services/geo/mccWards.js';
import {
  getAllWardRiskSnapshots,
  getWardRisk24hHistory,
  getWardRiskSnapshot,
} from '../../services/risk/riskEngine.js';
import { NotFoundError } from '../../utils/errors.js';

export const wardsRouter = Router();

wardsRouter.use(authenticate);

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const pointQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

wardsRouter.get('/geojson', (_req, res, next) => {
  try {
    res.json({
      metadata: getPublicGeoJson().metadata ?? null,
      featureCollection: getPublicGeoJson(),
      count: getPublicGeoJson().features.length,
    });
  } catch (err) {
    next(err);
  }
});

wardsRouter.get('/lookup', validateQuery(pointQuerySchema), async (req, res, next) => {
  try {
    const { lat, lng } = (req as unknown as { validatedQuery: { lat: number; lng: number } })
      .validatedQuery;
    const detected = findWardByPoint(lat, lng);
    if (!detected) {
      res.json({ point: { lat, lng }, insideCity: false, ward: null });
      return;
    }
    const dbWard = await prisma.ward.findUnique({ where: { kgisWardNo: detected.wardNo } });
    res.json({
      point: { lat, lng },
      insideCity: true,
      ward: {
        id: dbWard?.id ?? null,
        wardNo: detected.wardNo,
        wardName: detected.wardName,
        officialName: detected.wardName,
        kgisWardCode: detected.kgisWardCode,
      },
    });
  } catch (err) {
    next(err);
  }
});

wardsRouter.get('/map/stats', async (_req, res, next) => {
  try {
    res.json(await getPublicWardMapStats());
  } catch (err) {
    next(err);
  }
});

wardsRouter.get('/', async (_req, res, next) => {
  try {
    const snapshots = await getAllWardRiskSnapshots();
    res.json({
      simulated: snapshots.some((s) => s.simulated),
      simulationExpiresAt: snapshots[0]?.simulationExpiresAt ?? null,
      items: snapshots.map((s) => ({
        id: s.wardId,
        name: s.wardName,
        officialName: s.officialName,
        wardNo: s.wardNo,
        elevationM: s.elevationM,
        lat: s.lat,
        lng: s.lng,
        population: s.population,
        openDrainReports: s.openDrainReports,
        score: s.score,
        level: s.level,
        factors: s.factors,
        why: s.why,
        stale: s.stale,
        simulated: s.simulated,
        simulationExpiresAt: s.simulationExpiresAt,
        updatedAt: s.updatedAt,
        weather: s.weather,
      })),
    });
  } catch (err) {
    next(err);
  }
});

wardsRouter.get('/:id', validateParams(idParamSchema), async (req, res, next) => {
  try {
    const { id } = (req as unknown as { validatedParams: { id: number } }).validatedParams;
    const snap = await getWardRiskSnapshot(id);
    if (!snap) {
      throw new NotFoundError('Ward not found');
    }

    res.json({
      ward: {
        id: snap.wardId,
        name: snap.wardName,
        officialName: snap.officialName,
        wardNo: snap.wardNo,
        elevationM: snap.elevationM,
        lat: snap.lat,
        lng: snap.lng,
        population: snap.population,
        openDrainReports: snap.openDrainReports,
        score: snap.score,
        level: snap.level,
        factors: snap.factors,
        why: snap.why,
        stale: snap.stale,
        simulated: snap.simulated,
        simulationExpiresAt: snap.simulationExpiresAt,
        updatedAt: snap.updatedAt,
        weather: snap.weather,
      },
    });
  } catch (err) {
    next(err);
  }
});

wardsRouter.get('/:id/risk', validateParams(idParamSchema), async (req, res, next) => {
  try {
    const { id } = (req as unknown as { validatedParams: { id: number } }).validatedParams;
    const snap = await getWardRiskSnapshot(id);
    if (!snap) {
      throw new NotFoundError('Ward not found');
    }
    const history24h = await getWardRisk24hHistory(id);

    res.json({
      wardId: snap.wardId,
      wardName: snap.wardName,
      officialName: snap.officialName,
      wardNo: snap.wardNo,
      score: snap.score,
      level: snap.level,
      factors: snap.factors,
      why: snap.why,
      model: snap.model,
      updatedAt: snap.updatedAt,
      stale: snap.stale,
      simulated: snap.simulated,
      simulationExpiresAt: snap.simulationExpiresAt,
      weather: snap.weather,
      history24h,
    });
  } catch (err) {
    next(err);
  }
});
