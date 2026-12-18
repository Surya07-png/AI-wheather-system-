import { z } from 'zod';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { RISK_CONFIG, RiskLevel, scoreToLevel } from './riskConfig.js';

export interface UnresolvedDrainReportInput {
  severity: number;
  ageHours: number;
}

export interface RiskInput {
  wardId: number;
  wardName: string;
  elevationM: number;
  rainMm24h: number;
  rainMmNext1h: number;
  forecastMaxMmH: number;
  forecastNext24hMm: number;
  unresolvedDrainReports: UnresolvedDrainReportInput[];
  recentSevereEventsCount: number;
  hasWeatherData: boolean;
}

export interface RiskFactorDetail {
  key: string;
  label: string;
  value: number | string;
  unit: string;
  weight: number;
  maxPoints: number;
  contribution: number;
}

export interface RiskOutput {
  score: number;
  level: RiskLevel;
  factors: RiskFactorDetail[];
  why: string;
  model: string;
}

export interface RiskModel {
  readonly name: string;
  computeRisk(input: RiskInput): Promise<RiskOutput>;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export class RuleBasedRiskModel implements RiskModel {
  public readonly name = 'rules_v1';

  async computeRisk(input: RiskInput): Promise<RiskOutput> {
    const w = RISK_CONFIG.weights;

    // 1. Forecast rain intensity (max mm/h and next 24h total)
    let forecastPts = 0;
    const peakMmH = Math.max(0, input.rainMmNext1h, input.forecastMaxMmH);
    const next24hMm = Math.max(0, input.forecastNext24hMm);
    if (input.hasWeatherData) {
      const peakRatio = clamp(peakMmH / w.forecastIntensity.peakMmHReference, 0, 1);
      const totalRatio = clamp(next24hMm / w.forecastIntensity.next24hMmReference, 0, 1);
      forecastPts = Math.round((peakRatio * 0.6 + totalRatio * 0.4) * w.forecastIntensity.maxPoints);
    }

    // 2. Past 24h accumulated rainfall (soil & stormwater saturation)
    let pastRainPts = 0;
    const rain24h = Math.max(0, input.rainMm24h);
    if (input.hasWeatherData) {
      const rainRatio = clamp(rain24h / w.past24hRain.referenceMm, 0, 1);
      pastRainPts = Math.round(rainRatio * w.past24hRain.maxPoints);
    }

    // 3. Ward elevation vulnerability
    const safeElev = w.elevation.safeElevationM;
    const elevRatio = clamp((safeElev - Math.max(0, input.elevationM)) / safeElev, 0, 1);
    const elevationPts = Math.round(elevRatio * w.elevation.maxPoints);

    // 4. Count and age-weighted severity of unresolved blocked_drain / waterlogging reports
    let weightedReportUnits = 0;
    for (const r of input.unresolvedDrainReports) {
      const sevMultiplier = 0.6 + clamp(r.severity, 1, 3) * 0.35; // 0.95 to 1.65
      const ageMultiplier = 1 + clamp(r.ageHours / 72, 0, 0.75); // older unresolved drains raise risk
      weightedReportUnits += sevMultiplier * ageMultiplier;
    }
    const drainPts = Math.round(
      clamp(
        weightedReportUnits * w.unresolvedDrainReports.pointsPerWeightedReport,
        0,
        w.unresolvedDrainReports.maxPoints,
      ),
    );

    // 5. Recent flood / severe risk history
    const historyCount = Math.max(0, input.recentSevereEventsCount);
    const historyPts = Math.round(
      clamp(historyCount * w.recentFloodHistory.pointsPerEvent, 0, w.recentFloodHistory.maxPoints),
    );

    const score = clamp(
      forecastPts + pastRainPts + elevationPts + drainPts + historyPts,
      0,
      100,
    );
    const level = scoreToLevel(score);

    const factors: RiskFactorDetail[] = [
      {
        key: 'forecast_intensity',
        label: 'Forecast rain intensity (next 48h peak / 24h total)',
        value: input.hasWeatherData ? `${peakMmH.toFixed(1)} mm/h (${next24hMm.toFixed(1)} mm/24h)` : 'Unavailable',
        unit: 'mm/h',
        weight: w.forecastIntensity.weight,
        maxPoints: w.forecastIntensity.maxPoints,
        contribution: forecastPts,
      },
      {
        key: 'past_24h_rain',
        label: 'Accumulated rainfall (past 24h)',
        value: input.hasWeatherData ? Number(rain24h.toFixed(1)) : 'Unavailable',
        unit: 'mm',
        weight: w.past24hRain.weight,
        maxPoints: w.past24hRain.maxPoints,
        contribution: pastRainPts,
      },
      {
        key: 'elevation',
        label: 'Ward elevation above sea level',
        value: Number(input.elevationM.toFixed(1)),
        unit: 'm',
        weight: w.elevation.weight,
        maxPoints: w.elevation.maxPoints,
        contribution: elevationPts,
      },
      {
        key: 'unresolved_drains',
        label: 'Unresolved blocked drain & waterlogging reports (count & age)',
        value: input.unresolvedDrainReports.length,
        unit: 'reports',
        weight: w.unresolvedDrainReports.weight,
        maxPoints: w.unresolvedDrainReports.maxPoints,
        contribution: drainPts,
      },
      {
        key: 'flood_history',
        label: 'Recent flood & severe-risk history (14d)',
        value: historyCount,
        unit: 'events',
        weight: w.recentFloodHistory.weight,
        maxPoints: w.recentFloodHistory.maxPoints,
        contribution: historyPts,
      },
    ];

    const drivers = [...factors]
      .filter((f) => f.contribution > 0)
      .sort((a, b) => b.contribution - a.contribution)
      .slice(0, 3)
      .map((f) => `${f.label.toLowerCase()} (+${f.contribution} pts)`);

    const missingNote = input.hasWeatherData ? '' : ' Weather telemetry is currently unavailable.';
    const why = drivers.length
      ? `${input.wardName} is ${level.toUpperCase()} (${score}/100) primarily due to ${drivers.join(', ')}.${missingNote}`
      : `${input.wardName} is ${level.toUpperCase()} (${score}/100) with minimal flood drivers present.${missingNote}`;

    return {
      score,
      level,
      factors,
      why,
      model: this.name,
    };
  }
}

const externalResponseSchema = z.object({
  score: z.number().min(0).max(100),
  level: z.enum(['low', 'moderate', 'high', 'severe']).optional(),
  factors: z
    .array(
      z.object({
        key: z.string(),
        label: z.string(),
        value: z.union([z.number(), z.string()]),
        unit: z.string(),
        weight: z.number(),
        maxPoints: z.number(),
        contribution: z.number(),
      }),
    )
    .optional(),
  why: z.string().optional(),
});

export class ExternalHttpRiskModel implements RiskModel {
  public readonly name = 'external_http';
  private readonly fallback = new RuleBasedRiskModel();

  constructor(private readonly endpointUrl: string) {}

  async computeRisk(input: RiskInput): Promise<RiskOutput> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(this.endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'CivicPulse/1.0',
        },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`External risk model returned HTTP ${res.status}`);
      }
      const parsed = externalResponseSchema.safeParse(await res.json());
      if (!parsed.success) {
        throw new Error('External risk model returned invalid schema');
      }
      const score = Math.round(parsed.data.score);
      return {
        score,
        level: parsed.data.level ?? scoreToLevel(score),
        factors: parsed.data.factors ?? [],
        why: parsed.data.why ?? `${input.wardName} scored ${score}/100 via external ML model.`,
        model: this.name,
      };
    } catch (err) {
      logger.warn({ err, wardId: input.wardId }, 'External risk model failed; falling back to rules');
      return this.fallback.computeRisk(input);
    } finally {
      clearTimeout(timer);
    }
  }
}

let warnedAboutMissingExternalUrl = false;

function externalEndpoint(): string | undefined {
  if (env.RISK_MODEL !== 'external') return undefined;
  return env.RISK_MODEL_URL || undefined;
}

/** The model actually used for scoring, which may differ from the configured
 * one when an external model is requested but unusable. */
export function getEffectiveRiskModelName(): 'rules_v1' | 'external_http' {
  return externalEndpoint() ? 'external_http' : 'rules_v1';
}

export function getRiskModel(): RiskModel {
  const endpoint = externalEndpoint();
  if (endpoint) {
    return new ExternalHttpRiskModel(endpoint);
  }
  if (env.RISK_MODEL === 'external' && !warnedAboutMissingExternalUrl) {
    warnedAboutMissingExternalUrl = true;
    logger.warn(
      { riskModel: env.RISK_MODEL },
      'RISK_MODEL=external requires a valid RISK_MODEL_URL; using rule-based fallback',
    );
  }
  // Rules work offline and need no external service. ExternalHttpRiskModel also
  // falls back to this implementation per request when the upstream is down.
  return new RuleBasedRiskModel();
}
