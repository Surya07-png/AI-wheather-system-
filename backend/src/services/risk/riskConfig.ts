export const RISK_CONFIG = {
  thresholds: {
    lowMax: 34, // < 35 => low
    moderateMax: 59, // < 60 => moderate
    highMax: 79, // < 80 => high; >= 80 => severe
  },
  weights: {
    forecastIntensity: {
      maxPoints: 28,
      weight: 0.28,
      // 15 mm/h next-hour / peak forecast saturates intensity; 120 mm next-24h saturates 24h forecast
      peakMmHReference: 20,
      next24hMmReference: 100,
    },
    past24hRain: {
      maxPoints: 24,
      weight: 0.24,
      // 120 mm in past 24h saturates soil saturation / runoff
      referenceMm: 120,
    },
    elevation: {
      maxPoints: 20,
      weight: 0.2,
      // Wards >= 20 m elevation get 0 elevation risk; 0 m sea-level gets full 20 pts
      safeElevationM: 20,
    },
    unresolvedDrainReports: {
      maxPoints: 20,
      weight: 0.2,
      // Each open drain/waterlogging report adds base points scaled by severity & age
      pointsPerWeightedReport: 4.5,
    },
    recentFloodHistory: {
      maxPoints: 8,
      weight: 0.08,
      // Recent high/severe events or waterlogging incidents in last 14 days
      pointsPerEvent: 2.5,
    },
  },
} as const;

export type RiskLevel = 'low' | 'moderate' | 'high' | 'severe';

export function scoreToLevel(score: number): RiskLevel {
  if (score < 35) return 'low';
  if (score < 60) return 'moderate';
  if (score < 80) return 'high';
  return 'severe';
}
