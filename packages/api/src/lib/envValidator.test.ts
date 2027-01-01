import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateEnv, validateEnvOnStartup, getSafeEnvSummary } from './envValidator';
import { logger } from './logger';

const ORIGINAL_ENV = { ...process.env };

function applyBaseEnv(): void {
  process.env = {
    ...ORIGINAL_ENV,
    NODE_ENV: 'development',
    OPENING_GRANT_HMAC_KEYS: JSON.stringify({ active: 'test-v1',
      keys: { 'test-v1': Buffer.from('test-only-opening-grant-key-00001').toString('base64') } }),
    UPSTASH_REDIS_REST_URL: 'https://redis.example.invalid',
    UPSTASH_REDIS_REST_TOKEN: 'synthetic-redis-token',
    NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'a'.repeat(100),
    NEXT_PUBLIC_APP_URL: 'https://app.example.com',
    NEXT_PUBLIC_SITE_NAME: 'ExampleAI',
    NEXT_PUBLIC_SUPPORT_EMAIL: 'support@example.com',
    DATABASE_URL: 'postgresql://postgres:password@example.supabase.co:6543/postgres',
    SENTRY_AUTH_TOKEN: `sntrys_${'a'.repeat(32)}`,
    CRON_SECRET: 'synthetic-cron-secret',
  };
}

describe('validateEnv', () => {
  beforeEach(() => {
    applyBaseEnv();
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it.each(['WORKSPACE_PLATFORM_POSITION', 'WORKSPACE_WORK_VERSIONS', 'WORKSPACE_PLAN_CHANGES',
    'WORKSPACE_DAY_TASKS', 'WORKSPACE_SCHEDULE_DRAFTS', 'WORKSPACE_SCHEDULE_SIMULATION'])('checks %s', key => {
    for (const value of ['0', '1']) {
      process.env[key] = value;
      expect(validateEnv().valid).toBe(true);
    }
    process.env[key] = 'true';
    expect(validateEnv().errors.some(error => error.startsWith(key))).toBe(true);
  });

  it('accepts correctly formatted DATABASE_URL and SENTRY_AUTH_TOKEN values', () => {
    const result = validateEnv();

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('requires the independent HMAC keyring and never echoes its submitted value', () => {
    delete process.env.OPENING_GRANT_HMAC_KEYS;
    expect(validateEnv().errors.some(error => error.startsWith('OPENING_GRANT_HMAC_KEYS'))).toBe(true);
    process.env.OPENING_GRANT_HMAC_KEYS = 'private-invalid-value';
    const result = validateEnv();
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-invalid-value');
    expect(getSafeEnvSummary().OPENING_GRANT_HMAC_KEYS_SET).toBe('✓');
  });

  it('startup validation reports a missing or malformed HMAC keyring without throwing or logging its value', () => {
    process.env.NODE_ENV = 'production';
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      delete process.env.OPENING_GRANT_HMAC_KEYS;
      expect(validateEnvOnStartup().valid).toBe(false);
      process.env.OPENING_GRANT_HMAC_KEYS = 'test-only-malformed-keyring';
      expect(validateEnvOnStartup().valid).toBe(false);
      expect(error).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(error.mock.calls)).toContain('OPENING_GRANT_HMAC_KEYS');
      expect(JSON.stringify(error.mock.calls)).not.toContain('test-only-malformed-keyring');
    } finally {
      error.mockRestore();
    }
  });

  it('startup validation logs a pass when everything required is configured', () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {});
    try {
      expect(validateEnvOnStartup().valid).toBe(true);
      expect(info).toHaveBeenCalledWith('system', 'env_validation_passed', expect.anything());
    } finally {
      info.mockRestore();
    }
  });

  it('production requires CRON_SECRET', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CRON_SECRET;
    const result = validateEnv();
    expect(result.valid).toBe(false);
    expect(result.errors.some(error => error.includes('CRON_SECRET'))).toBe(true);
  });

  it('rejects DATABASE_URL values polluted with a duplicated key prefix', () => {
    process.env.DATABASE_URL = 'DATABASE_URL=postgresql://postgres:password@example.supabase.co:6543/postgres';

    const result = validateEnv();

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'DATABASE_URL: DATABASE_URL 的值包含重复的 DATABASE_URL= 前缀，请修正环境变量来源'
    );
  });

  it('rejects SENTRY_AUTH_TOKEN values polluted with a duplicated key prefix', () => {
    process.env.SENTRY_AUTH_TOKEN = `SENTRY_AUTH_TOKEN=sntrys_${'a'.repeat(32)}`;

    const result = validateEnv();

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'SENTRY_AUTH_TOKEN: SENTRY_AUTH_TOKEN 的值包含重复的 SENTRY_AUTH_TOKEN= 前缀，请修正环境变量来源'
    );
  });

  it('requires NEXT_PUBLIC_APP_URL in production', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.NEXT_PUBLIC_APP_URL;

    const result = validateEnv();

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('生产环境必须配置 NEXT_PUBLIC_APP_URL');
  });

  it('rejects localhost NEXT_PUBLIC_APP_URL in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    const result = validateEnv();

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('生产环境不能使用 localhost NEXT_PUBLIC_APP_URL');
  });

  it('requires NEXT_PUBLIC_APP_URL when Stripe is partially configured', () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    process.env.STRIPE_SECRET_KEY = 'sk_test_1234567890';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_1234567890';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_1234567890';

    const result = validateEnv();

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('启用 Stripe 时必须配置 NEXT_PUBLIC_APP_URL');
  });

  it('allows provider credentials to be absent and still flags ANTHROPIC', () => {
    process.env.ANTHROPIC_API_KEY = `sk-ant-${'a'.repeat(40)}`;

    const result = validateEnv();

    expect(result.valid).toBe(true);
    expect(result.errors.join('\n')).not.toContain('provider credential');
    expect(result.warnings).toContain('ANTHROPIC_API_KEY 已退役；Claude 模型通过 OpenRouter 调用（密钥在后台“第三方密钥”页填写）');
  });

  it('requires SUPABASE_SERVICE_ROLE_KEY when Stripe is enabled', () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.STRIPE_SECRET_KEY = 'sk_test_1234567890';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_1234567890';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_1234567890';

    const result = validateEnv();

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('启用 Stripe 时必须配置 SUPABASE_SERVICE_ROLE_KEY');
  });
});


describe('fail-closed Redis configuration preflight', () => {
  beforeEach(applyBaseEnv);
  afterEach(() => { process.env = { ...ORIGINAL_ENV }; });
  for (const environment of ['development', 'staging', 'production'] as const) {
    it.each(['both', 'url', 'token'] as const)(`${environment}: rejects missing %s`, missing => {
      process.env.NODE_ENV = environment;
      process.env.RATE_LIMIT_FAIL_CLOSED = 'false';
      if (missing !== 'token') delete process.env.UPSTASH_REDIS_REST_URL;
      if (missing !== 'url') delete process.env.UPSTASH_REDIS_REST_TOKEN;
      const result = validateEnv();
      expect(result.valid).toBe(false);
      expect(result.errors.some(error => error.startsWith('UPSTASH_REDIS_REST_'))).toBe(true);
    });
    it(`${environment}: accepts the configured pair`, () => {
      process.env.NODE_ENV = environment;
      expect(validateEnv().valid).toBe(true);
    });
  }
  it('Preview cannot bypass missing Redis with development NODE_ENV', () => {
    process.env.VERCEL_ENV = 'preview';
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    expect(validateEnv().valid).toBe(false);
  });
  it.each([
    ['UPSTASH_REDIS_REST_URL', 'not-a-url'],
    ['UPSTASH_REDIS_REST_URL', 'redis://example.invalid'],
    ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_URL=https://redis.invalid'],
    ['UPSTASH_REDIS_REST_TOKEN', ''],
    ['UPSTASH_REDIS_REST_TOKEN', '  '],
    ['UPSTASH_REDIS_REST_TOKEN', 'UPSTASH_REDIS_REST_TOKEN=private-value'],
  ])('rejects invalid %s without exposing its value', (key, value) => {
    process.env[key] = value;
    const result = validateEnv();
    expect(result.valid).toBe(false);
    expect(result.errors.some(error => error.startsWith(key))).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-value');
  });
  it('only exposes presence in the safe summary', () => {
    const summary = getSafeEnvSummary();
    expect(summary.UPSTASH_REDIS_URL_SET).toBe('✓');
    expect(summary.UPSTASH_REDIS_TOKEN_SET).toBe('✓');
    expect(JSON.stringify(summary)).not.toContain('synthetic-redis-token');
    expect(JSON.stringify(summary)).not.toContain('redis.example.invalid');
  });
});

describe('PHONE-OTP SMS variables', () => {
  it('refuses the fake sender on production and needs all four Aliyun names', async () => {
    const { smsEnvErrors } = await import('./envValidator');
    const production = { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main', VERCEL_PROJECT_PRODUCTION_URL: 'www.graylum.com' };
    expect(smsEnvErrors({ SMS_PROVIDER: 'fake', ...production })).toEqual(['正式环境不能使用 SMS_PROVIDER=fake']);
    expect(smsEnvErrors({ SMS_PROVIDER: 'fake', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'staging' })).toEqual([]);
    expect(smsEnvErrors({})).toEqual([]);
    expect(smsEnvErrors({ SMS_PROVIDER: 'aliyun', ALIYUN_SMS_ACCESS_KEY_ID: 'id', ALIYUN_SMS_SIGN_NAME: 's' })).toEqual([
      'SMS_PROVIDER=aliyun 时必须配置 ALIYUN_SMS_ACCESS_KEY_SECRET', 'SMS_PROVIDER=aliyun 时必须配置 ALIYUN_SMS_TEMPLATE_CODE',
    ]);
  });
});
