/**
 * 环境变量验证器
 *
 * 在应用启动时验证必需的环境变量
 * 确保生产环境不使用测试密钥
 */

import { z } from 'zod';
import { openingGrantKeyringIsValid } from './openingGrantKeyring';
import { logger } from './logger';
import { mayUseFakeSms } from '../services/phoneAuth/sms/productionGuard';

// ============================================
// 环境变量 Schema
// ============================================

const hasDuplicatedEnvPrefix = (value: string, key: string) =>
  value.startsWith(`${key}=`) ||
  value.startsWith(`"${key}=`) ||
  value.startsWith(`'${key}=`);

const rejectDuplicatedEnvPrefix = (key: string) =>
  z.string().refine(
    (value) => !hasDuplicatedEnvPrefix(value, key),
    `${key} 的值包含重复的 ${key}= 前缀，请修正环境变量来源`
  );

const optionalString = z.string().optional();

const envSchema = z.object({
  // Node 环境
  NODE_ENV: z.enum(['development', 'staging', 'production']).default('development'),

  OPENING_GRANT_HMAC_KEYS: z.string().refine(openingGrantKeyringIsValid,
    'OPENING_GRANT_HMAC_KEYS missing or invalid'),

  // Supabase (必需)
  NEXT_PUBLIC_SUPABASE_URL: z
    .string()
    .url()
    .refine(
      (url) => url.includes('.supabase.co'),
      'NEXT_PUBLIC_SUPABASE_URL 必须是有效的 Supabase URL'
    ),

  NEXT_PUBLIC_SUPABASE_ANON_KEY: z
    .string()
    .min(100, 'NEXT_PUBLIC_SUPABASE_ANON_KEY 格式无效'),

  NEXT_PUBLIC_APP_URL: z
    .string()
    .url('NEXT_PUBLIC_APP_URL 必须是有效的 URL')
    .optional(),

  NEXT_PUBLIC_SITE_NAME: z
    .string()
    .min(1, 'NEXT_PUBLIC_SITE_NAME 不能为空')
    .optional(),

  NEXT_PUBLIC_SUPPORT_EMAIL: z
    .string()
    .email('NEXT_PUBLIC_SUPPORT_EMAIL 必须是有效的邮箱地址')
    .optional(),

  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(100, 'SUPABASE_SERVICE_ROLE_KEY 格式无效')
    .optional(),

  // Database
  DATABASE_URL: rejectDuplicatedEnvPrefix('DATABASE_URL')
    .refine(
      (url) => url.startsWith('postgresql://') || url.startsWith('postgres://'),
      'DATABASE_URL 必须是有效的 PostgreSQL 连接字符串'
    )
    .optional(),

  // Sentry (可选但推荐)
  NEXT_PUBLIC_SENTRY_DSN: z
    .string()
    .url()
    .optional(),

  // Stripe (可选，启用支付时必需)
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^sk_(test|live)_/, 'STRIPE_SECRET_KEY 必须是有效的 Stripe Secret Key')
    .optional(),

  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z
    .string()
    .regex(/^pk_(test|live)_/, 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY 必须是有效的 Stripe Publishable Key')
    .optional(),

  STRIPE_WEBHOOK_SECRET: z
    .string()
    .regex(/^whsec_/, 'STRIPE_WEBHOOK_SECRET 必须以 whsec_ 开头')
    .optional(),

  // PHONE-OTP (Owner 2026-11-07): mainland phone sign-in. All optional, so the site runs without them; the SMS routes
  // answer 503 and log which name is missing. fake on staging/previews, aliyun on production (fake is refused there).
  SMS_PROVIDER: z.enum(['fake', 'aliyun']).optional(),
  SEND_SMS_HOOK_SECRET: z.string().regex(/^(v1,)?whsec_[A-Za-z0-9+/=]+$/, 'SEND_SMS_HOOK_SECRET 必须是 Supabase 显示的 v1,whsec_… 格式')
    .optional(),
  ALIYUN_SMS_ACCESS_KEY_ID: optionalString,
  ALIYUN_SMS_ACCESS_KEY_SECRET: optionalString,
  ALIYUN_SMS_SIGN_NAME: optionalString,
  ALIYUN_SMS_TEMPLATE_CODE: optionalString,

  // ANALYTICS-A7S (replaces pvuv.ai): AI-crawler page fetches and delivered payments go to A7s only when this is set.
  // A secret (a7s_sk_...): server only, never NEXT_PUBLIC_, never logged.
  A7S_SECRET_KEY: optionalString,

  SENTRY_AUTH_TOKEN: rejectDuplicatedEnvPrefix('SENTRY_AUTH_TOKEN')
    .regex(/^sntrys_/, 'SENTRY_AUTH_TOKEN 必须以 sntrys_ 开头')
    .optional(),

  // Distributed admission is fail-closed in every environment. Both are required.
  UPSTASH_REDIS_REST_URL: rejectDuplicatedEnvPrefix('UPSTASH_REDIS_REST_URL')
    .url('UPSTASH_REDIS_REST_URL 必须是有效的 HTTP(S) URL')
    .regex(/^https?:\/\//, 'UPSTASH_REDIS_REST_URL 必须使用 HTTP(S)'),
  UPSTASH_REDIS_REST_TOKEN: rejectDuplicatedEnvPrefix('UPSTASH_REDIS_REST_TOKEN')
    .min(1, 'UPSTASH_REDIS_REST_TOKEN 不能为空')
    .regex(/^\S+$/, 'UPSTASH_REDIS_REST_TOKEN 不能包含空白字符'),

  // 定时任务、签名和日志
  CRON_SECRET: z.string().min(1, 'CRON_SECRET 不能为空').optional(),
  API_SIGNATURE_SECRET: z.string().min(1).optional(),
  REQUIRE_API_SIGNATURE: optionalString,
  LOG_LEVEL: optionalString,

  // ALERT-FEISHU：Owner 业务告警的飞书群机器人（地址带机器人令牌，两个都是密钥）。可选：不设就不发告警；
  // 地址格式在 ownerAlerts/config.ts 用到时才检查，填错只会关掉告警，不会让网站报错。
  FEISHU_ALERT_WEBHOOK_URL: optionalString,
  FEISHU_ALERT_SECRET: optionalString,

  // 已退役，仅用于提示（见 validateEnv）
  ANTHROPIC_API_KEY: optionalString,

  // 收款：Stripe 对账模式与 Waffo（成对的 test/正式配置，缺哪个由对应功能自己判定）
  STRIPE_CARD_RECONCILIATION_MODE: optionalString,
  WAFFO_MERCHANT_ID: optionalString,
  WAFFO_MERCHANT_NAMESPACE: optionalString,
  WAFFO_STORE_ID: optionalString,
  WAFFO_PRIVATE_KEY: optionalString,
  WAFFO_WEBHOOK_PUBLIC_KEY: optionalString,
  WAFFO_TEST_OPERATIONS_ENABLED: optionalString,
  WAFFO_TEST_MERCHANT_ID: optionalString,
  WAFFO_TEST_MERCHANT_NAMESPACE: optionalString,
  WAFFO_TEST_STORE_ID: optionalString,
  WAFFO_TEST_PRIVATE_KEY: optionalString,
  WAFFO_TEST_WEBHOOK_PUBLIC_KEY: optionalString,

  // STORAGE-R2 (Owner 2026-12-20): this environment's Cloudflare R2 bucket for all user files. The access key is scoped to
  // that one bucket (Object Read & Write) and entered by the Owner. R2_ENDPOINT only points a local run at a stand-in.
  R2_ACCOUNT_ID: optionalString,
  R2_BUCKET: optionalString,
  R2_ACCESS_KEY_ID: optionalString,
  R2_SECRET_ACCESS_KEY: optionalString,
  R2_ENDPOINT: optionalString,

  // INTEGRATION-SHOTVIVA: the Shotviva origin the connector calls (https://shotviva.com in production). Unset: connector off.
  SHOTVIVA_BASE_URL: optionalString,

  // Sentry 构建与环境标识
  SENTRY_ORG: optionalString,
  SENTRY_PROJECT: optionalString,
  SENTRY_ENVIRONMENT: optionalString,
  APP_ENV: optionalString,
  NEXT_PUBLIC_APP_ENV: optionalString,
  ENABLE_SENTRY_BUILD_UPLOAD: optionalString,

  // 前端公开配置与功能开关
  NEXT_PUBLIC_APP_NAME: optionalString,
  NEXT_PUBLIC_AUTH_APP_URL: optionalString,
  NEXT_PUBLIC_COMPOSER_REFERENCES: optionalString,
  NEXT_PUBLIC_LIBRARY_DOCX_EXTRACTION: optionalString,
  NEXT_PUBLIC_LIBRARY_PDF_EXTRACTION: optionalString,
  NEXT_PUBLIC_LIBRARY_SCAN_RECOGNITION: optionalString,
  // VOICE-2 PR-7 「从 Google 云端硬盘选择」: public identifiers, all optional; without all three the button is hidden.
  NEXT_PUBLIC_GOOGLE_PICKER_API_KEY: optionalString,
  NEXT_PUBLIC_GOOGLE_OAUTH_CLIENT_ID: optionalString,
  NEXT_PUBLIC_GOOGLE_APP_ID: optionalString,
  NEXT_PUBLIC_GA4_MEASUREMENT_ID: optionalString,
  NEXT_PUBLIC_VERCEL_ANALYTICS_CATEGORY: optionalString,

  // 平台注入和测试专用
  CI: optionalString,
  NEXT_PUBLIC_TOPIC_PREVIEW: z.enum(['0', '1']).optional(),
  WORKSPACE_GOAL_COACH: z.enum(['0', '1']).optional(),
  NEXT_PUBLIC_COACH_PREVIEW: z.enum(['0', '1']).optional(),
  // These server flags also require an eligible workspace host.
  WORKSPACE_REVIEW_ADVICE: z.enum(['0', '1']).optional(),
  WORKSPACE_PLATFORM_POSITION: z.enum(['0', '1']).optional(),
  WORKSPACE_WORK_VERSIONS: z.enum(['0', '1']).optional(),
  WORKSPACE_PLAN_CHANGES: z.enum(['0', '1']).optional(),
  WORKSPACE_DAY_TASKS: z.enum(['0', '1']).optional(),
  WORKSPACE_SCHEDULE_DRAFTS: z.enum(['0', '1']).optional(),
  WORKSPACE_SCHEDULE_SIMULATION: z.enum(['0', '1']).optional(),
  SIM_KEEP_COMPILED: optionalString, // 仅模拟浏览器测试的开发服务器使用（apps/web/next.config.ts），生产不设置
  NEXT_RUNTIME: optionalString,
  VERCEL: optionalString,
  VERCEL_ENV: optionalString,
  VERCEL_TARGET_ENV: optionalString,
  VERCEL_URL: optionalString,
  VERCEL_GIT_COMMIT_SHA: optionalString,
  NEXT_PUBLIC_CACHE_BUILD: optionalString,
  SECURITY_E2E_LOCAL_ONLY: optionalString,
  V3_RUNTIME_LOCAL_ENDPOINT: optionalString,
  // CORE-PATH-V2 2.8: the database host this deployment declares; POST /api/turn refuses when it is not the one it connects to.
  TURN_DATABASE_HOST: optionalString,
  // Staging load tests only (apps/web/src/lib/loadtest-model-stub.ts): both unset everywhere else.
  LOADTEST_MODEL_STUB_URL: optionalString,
  LOADTEST_STUB_DB_HOST: optionalString,
});

/** 代码里允许读取的全部环境变量名；safeguard 测试要求代码里读取的每个环境变量名都在这里。 */
export const ENV_SCHEMA_KEYS: readonly string[] = Object.keys(envSchema.shape);

/** CORE-PATH-V2 POST /api/turn: what the route needs from the environment, read here instead of in the route. */
export function readTurnRouteEnv() {
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY, databaseHost: process.env.TURN_DATABASE_HOST,
    // The rate-limit namespace (redisRateLimiter keeps production apart): production only on the production deployment.
    environment: process.env.VERCEL_ENV === 'production' ? 'production' as const : 'staging' as const,
  };
}

/** PROFILE-AVATAR /api/profile/avatar: the Supabase connection a route needs to check the caller and write as the service. */
export function readSupabaseRouteEnv() {
  return { url: process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY };
}

/** Only Redis is in this task's deployment preflight; reuse the same schema. */
export function validateRedisEnvForBuild(): void {
  // Vercel builds (including custom staging environments) must have Redis.
  // Local/secretless CI builds do not deploy; request checks still fail closed.
  if (!process.env.VERCEL && !process.env.VERCEL_ENV && !process.env.VERCEL_TARGET_ENV) return;
  const result = envSchema.pick({
    UPSTASH_REDIS_REST_URL: true,
    UPSTASH_REDIS_REST_TOKEN: true,
  }).safeParse(process.env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(issue => issue.path.join('.')))];
    // Never include submitted values (including malformed credentials) in build logs.
    throw new Error(`Redis deployment configuration missing or invalid: ${fields.join(', ')}`);
  }
}

/** PHONE-OTP: the fake SMS sender never on the production site, and the aliyun one only with all four of its names. */
export function smsEnvErrors(env: Record<string, string | undefined>): string[] {
  const provider = env.SMS_PROVIDER?.trim();
  if (provider === 'fake' && !mayUseFakeSms(env)) return ['正式环境不能使用 SMS_PROVIDER=fake'];
  if (provider !== 'aliyun') return [];
  return ['ALIYUN_SMS_ACCESS_KEY_ID', 'ALIYUN_SMS_ACCESS_KEY_SECRET', 'ALIYUN_SMS_SIGN_NAME', 'ALIYUN_SMS_TEMPLATE_CODE']
    .filter(name => !env[name]?.trim()).map(name => `SMS_PROVIDER=aliyun 时必须配置 ${name}`);
}

// ============================================
// 验证结果类型
// ============================================

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  environment: string;
}

// ============================================
// 验证函数
// ============================================

/**
 * 验证环境变量
 * @returns 验证结果
 */
export function validateEnv(): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  // 1. 基本 Schema 验证
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    result.error.issues.forEach((issue) => {
      errors.push(`${issue.path.join('.')}: ${issue.message}`);
    });
  }

  const env = result.success ? result.data : null;
  const nodeEnv = env?.NODE_ENV ?? process.env.NODE_ENV ?? 'development';
  // The OpenRouter key is entered in the admin's third-party keys page (Vault, ADMIN-SECRETS OR-1), not here.
  if (process.env.ANTHROPIC_API_KEY) {
    warnings.push('ANTHROPIC_API_KEY 已退役；Claude 模型通过 OpenRouter 调用（密钥在后台“第三方密钥”页填写）');
  }

  // 2. 生产环境特殊检查
  if (nodeEnv === 'production') {
    // 检查 Sentry 是否配置
    if (!process.env.NEXT_PUBLIC_SENTRY_DSN) {
      warnings.push('生产环境建议配置 Sentry 错误监控');
    }

    if (!process.env.NEXT_PUBLIC_APP_URL) {
      errors.push('生产环境必须配置 NEXT_PUBLIC_APP_URL');
    }

    if (!process.env.CRON_SECRET) {
      errors.push('生产环境必须配置 CRON_SECRET（定时任务会因此全部 500）');
    }

    if (!process.env.NEXT_PUBLIC_SITE_NAME) {
      warnings.push('生产环境建议配置 NEXT_PUBLIC_SITE_NAME');
    }

    if (!process.env.NEXT_PUBLIC_SUPPORT_EMAIL) {
      warnings.push('生产环境建议配置 NEXT_PUBLIC_SUPPORT_EMAIL');
    }

    // 检查 Service Role Key
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
      warnings.push('生产环境建议配置 SUPABASE_SERVICE_ROLE_KEY');
    }

    if (process.env.STRIPE_SECRET_KEY?.includes('_test_')) {
      warnings.push('生产环境检测到 Stripe 测试密钥，请确认是否仍处于 Test Mode');
    }
  }

  const hasAnyStripeKey = Boolean(
    process.env.STRIPE_SECRET_KEY ||
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ||
    process.env.STRIPE_WEBHOOK_SECRET
  );

  if (hasAnyStripeKey) {
    if (!process.env.STRIPE_SECRET_KEY) {
      errors.push('启用 Stripe 时必须配置 STRIPE_SECRET_KEY');
    }
    if (!process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY) {
      errors.push('启用 Stripe 时必须配置 NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY');
    }
    if (!process.env.STRIPE_WEBHOOK_SECRET) {
      errors.push('启用 Stripe 时必须配置 STRIPE_WEBHOOK_SECRET');
    }
    if (!process.env.NEXT_PUBLIC_APP_URL) {
      errors.push('启用 Stripe 时必须配置 NEXT_PUBLIC_APP_URL');
    }
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
      errors.push('启用 Stripe 时必须配置 SUPABASE_SERVICE_ROLE_KEY');
    }
  }

  errors.push(...smsEnvErrors(process.env));

  // 3. 安全检查
  // 检查是否有明文密码在环境变量名中
  const sensitivePatterns = [
    /password.*=.+/i,
    /secret.*=.+/i,
    /token.*=.+/i,
    /key.*=.+/i,
  ];

  // 检查 Supabase URL 是否匹配环境
  if (nodeEnv === 'production') {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
    if (supabaseUrl.includes('localhost') || supabaseUrl.includes('127.0.0.1')) {
      errors.push('生产环境不能使用 localhost Supabase URL');
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? '';
    if (appUrl.includes('localhost') || appUrl.includes('127.0.0.1')) {
      errors.push('生产环境不能使用 localhost NEXT_PUBLIC_APP_URL');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    environment: nodeEnv,
  };
}

/**
 * 在启动时验证并写日志。缺必填项只记 error（instrumentation 再上报 Sentry），
 * 不 throw：上线日漏配要看得见，但不能让整站起不来。
 */
export function validateEnvOnStartup(): ValidationResult {
  const result = validateEnv();

  for (const warning of result.warnings) {
    logger.warn('system', 'env_validation_warning', { environment: result.environment, warning });
  }
  if (result.valid) {
    logger.info('system', 'env_validation_passed', { environment: result.environment });
  } else {
    logger.error('system', 'env_validation_failed', {
      environment: result.environment,
      errors: result.errors,
    });
  }
  return result;
}

/**
 * 获取安全的环境变量摘要 (用于日志，不包含敏感值)
 */
export function getSafeEnvSummary(): Record<string, string> {
  return {
    NODE_ENV: process.env.NODE_ENV ?? 'undefined',
    SUPABASE_URL_SET: process.env.NEXT_PUBLIC_SUPABASE_URL ? '✓' : '✗',
    SUPABASE_ANON_KEY_SET: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ? '✓' : '✗',
    APP_URL_SET: process.env.NEXT_PUBLIC_APP_URL ? '✓' : '✗',
    SITE_NAME_SET: process.env.NEXT_PUBLIC_SITE_NAME ? '✓' : '✗',
    SUPPORT_EMAIL_SET: process.env.NEXT_PUBLIC_SUPPORT_EMAIL ? '✓' : '✗',
    SUPABASE_SERVICE_KEY_SET: process.env.SUPABASE_SERVICE_ROLE_KEY ? '✓' : '✗',
    OPENING_GRANT_HMAC_KEYS_SET: process.env.OPENING_GRANT_HMAC_KEYS ? '✓' : '✗',
    DATABASE_URL_SET: process.env.DATABASE_URL ? '✓' : '✗',
    ANTHROPIC_KEY_RETIRED_SET: process.env.ANTHROPIC_API_KEY ? '⚠' : '✗',
    UPSTASH_REDIS_URL_SET: process.env.UPSTASH_REDIS_REST_URL ? '✓' : '✗',
    UPSTASH_REDIS_TOKEN_SET: process.env.UPSTASH_REDIS_REST_TOKEN ? '✓' : '✗',
    STRIPE_SECRET_KEY_SET: process.env.STRIPE_SECRET_KEY ? '✓' : '✗',
    STRIPE_PUBLISHABLE_KEY_SET: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ? '✓' : '✗',
    STRIPE_WEBHOOK_SECRET_SET: process.env.STRIPE_WEBHOOK_SECRET ? '✓' : '✗',
    SENTRY_DSN_SET: process.env.NEXT_PUBLIC_SENTRY_DSN ? '✓' : '✗',
    SENTRY_AUTH_TOKEN_SET: process.env.SENTRY_AUTH_TOKEN ? '✓' : '✗',
  };
}

/** INTEGRATION-SHOTVIVA: what the connect and callback routes and the connector service read from the environment. */
export function readShotvivaRouteEnv() {
  return { supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL, anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY, shotvivaBaseUrl: process.env.SHOTVIVA_BASE_URL };
}
