import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const originalEnv = { ...process.env };

const baseline: Record<string, string> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'file:./env-risk-test.db',
  JWT_ACCESS_SECRET: 'env_test_access_secret_at_least_32_chars',
  JWT_REFRESH_SECRET: 'env_test_refresh_secret_at_least_32_chars',
  RISK_MODEL: 'rules',
  CORS_ORIGINS: 'http://localhost:4000',
  ENABLE_EMAIL: 'false',
  ENABLE_TWILIO: 'false',
  CRON_ENABLED: 'false',
};

function setVars(vars: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

beforeEach(() => {
  vi.resetModules();
  setVars({ ...baseline, RISK_MODEL_URL: undefined });
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
  vi.restoreAllMocks();
  vi.resetModules();
});

async function loadEnv() {
  return import('../src/config/env.js');
}

async function loadRiskModel() {
  return import('../src/services/risk/riskModel.js');
}

const simulationLikeInput = {
  wardId: 1,
  wardName: 'Bunder (Harbour)',
  elevationM: 1.5,
  rainMm24h: 180,
  rainMmNext1h: 15,
  forecastMaxMmH: 15,
  forecastNext24hMm: 180,
  unresolvedDrainReports: [{ severity: 3, ageHours: 80 }],
  recentSevereEventsCount: 2,
  hasWeatherData: true,
};

describe('Environment: optional RISK_MODEL_URL', () => {
  it('allows the variable to be unset entirely', async () => {
    const { env } = await loadEnv();
    expect(env.RISK_MODEL).toBe('rules');
    expect(env.RISK_MODEL_URL).toBeUndefined();
  });

  it.each(['', '   '])('treats %j as unset rather than an invalid URL', async (value) => {
    setVars({ RISK_MODEL_URL: value });
    const { env } = await loadEnv();
    expect(env.RISK_MODEL_URL).toBeUndefined();
  });

  it('still accepts a syntactically valid URL unchanged', async () => {
    setVars({ RISK_MODEL_URL: ' http://risk-model:8080/predict ' });
    const { env } = await loadEnv();
    expect(env.RISK_MODEL_URL).toBe('http://risk-model:8080/predict');
  });

  it('still rejects a non-empty invalid URL', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setVars({ RISK_MODEL_URL: 'not-a-url' });
    await expect(loadEnv()).rejects.toThrow('Invalid environment variables');
  });

  it('does not weaken validation of unrelated environment variables', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setVars({ JWT_ACCESS_SECRET: 'too-short' });
    await expect(loadEnv()).rejects.toThrow('Invalid environment variables');
  });
});

describe('Risk model fallback without an external service', () => {
  it('uses rule-based scoring and reports it when external mode has no URL', async () => {
    setVars({ RISK_MODEL: 'external', RISK_MODEL_URL: '' });
    const { getRiskModel, getEffectiveRiskModelName } = await loadRiskModel();
    expect(getEffectiveRiskModelName()).toBe('rules_v1');

    const model = getRiskModel();
    expect(model.name).toBe('rules_v1');
    const output = await model.computeRisk(simulationLikeInput);
    expect(output.score).toBeGreaterThan(0);
    expect(output.factors).toHaveLength(5);
  });

  it('falls back to rules per request when the external endpoint is unreachable', async () => {
    setVars({ RISK_MODEL: 'external', RISK_MODEL_URL: 'http://127.0.0.1:1/unreachable' });
    const { getRiskModel, getEffectiveRiskModelName } = await loadRiskModel();
    expect(getEffectiveRiskModelName()).toBe('external_http');

    const output = await getRiskModel().computeRisk(simulationLikeInput);
    expect(output.model).toBe('rules_v1');
    expect(output.level).toMatch(/^(low|moderate|high|severe)$/);
  });
});
