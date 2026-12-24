import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { MAX_UPLOAD_BYTES } from '@veyra/shared';
import { DOCUMENT_LIMITS } from '@veyra/extractor';
import { Secret } from './secret';
import { parseServiceAccount } from './sources/google';
import { Keyring, KeyringError } from './storage/keyring';

/**
 * Deployment configuration (Phase 6). Everything environment-specific comes from environment
 * variables, validated once at startup. A deployment that is missing or misstates something does
 * not start: `loadConfig` returns the problems by variable NAME, never with their values.
 *
 * Environments: `development` (local, demo on by default), `staging` (a production-like copy with
 * its own data, storage and ERP), `production` (no demo, no dev endpoints, no fixtures).
 */
export const ENVIRONMENTS = ['development', 'staging', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/**
 * Where uploaded documents are kept: a folder (a persistent disk when deployed), encrypted at rest
 * when `encryption` is set (required in production; docs/SECURITY.md, "Encryption at rest").
 */
export interface StorageConfig {
  kind: 'local';
  dir: string;
  encryption: {
    /** VEYRA_DATA_KEYS: `id:base64-key` pairs (the key-encryption keys). Never logged. */
    keys: Secret;
    /** VEYRA_DATA_KEY_ACTIVE: the id new data is encrypted with. */
    activeId: string;
    /** VEYRA_ENCRYPT_REQUIRE: refuse to read files stored unencrypted (after the migration). */
    requireEncrypted: boolean;
  } | null;
}

/**
 * The ERP connector's own configuration (Phase 6C): the ONLY object that will ever carry ERP
 * credentials. It is built here, handed to the composition root's connector factory and nowhere
 * else (not the workflow, the HTTP layer, the audit trail or the browser). The fake ERP needs no
 * credentials; a real connector adds its fields here as `Secret`s.
 */
export interface ErpConnectorConfig {
  kind: 'fake';
}

export interface VeyraConfig {
  environment: Environment;
  /** The one organization this deployment serves (Phase 6C). */
  organizationName: string;
  host: string;
  port: number;
  dataDir: string;
  /**
   * The Veyra application database: PostgreSQL. `url` is required in staging and production;
   * in development it may be null (the embedded engine in `<dataDir>/pgdata` is used).
   */
  database: {
    /** A secret (it usually holds the password): `reveal()` only where the pool is opened. */
    url: Secret | null;
    /**
     * Optional separate credential for `db:migrate` (a role that may change the schema), so the
     * running API can use a role that cannot. Falls back to `url`.
     */
    migrationUrl: Secret | null;
    pool: { max: number; connectTimeoutMs: number; statementTimeoutMs: number };
  };
  /** Apply pending database migrations at startup (off in production: run `db:migrate`). */
  migrateOnStart: boolean;
  storage: StorageConfig;
  /** Only the fake ERP exists so far; production must name it explicitly. */
  erp: ErpConnectorConfig;
  /** Sign-in and sessions (Phase 6C). */
  auth: {
    session: { idleMs: number; absoluteMs: number };
    /** Session cookie only over HTTPS. Always true in production. */
    cookieSecure: boolean;
    /** Demo only (never production): the PIN that opens a demo session. */
    demoPin: Secret | null;
  };
  /**
   * Browser origins (Phase 6C). `publicOrigins`: where users open Veyra (state-changing requests
   * from any other origin are refused). `corsOrigins`: other origins allowed to call the API with
   * credentials (empty: no CORS at all, the normal same-origin deployment). Never "*".
   */
  http: { publicOrigins: string[]; corsOrigins: string[] };
  demo: boolean;
  /** The demo's sample business (docs/DEMO.md §10): `brewery` unless set otherwise. */
  demoBusiness: 'brewery' | 'manufacturing';
  allowFixtureExtractor: boolean;
  /**
   * The cloud reader for scans and photos (AWS Textract): off unless VEYRA_OCR=textract with
   * AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY. Only page images go to AWS, in `region` (Mumbai by
   * default); Tesseract on Veyrafy's own server reads whenever AWS cannot. Production refuses it
   * unless VEYRA_OCR_ALLOW_PRODUCTION=true records that the client agreed.
   */
  /**
   * The AI vision reader (Gemini): off unless VEYRA_AI_READER=gemini with a GEMINI_API_KEY. It sends
   * each document to Google, so production refuses it unless VEYRA_AI_ALLOW_PRODUCTION=true
   * records that the client agreed. The product's own screens only: the Verify API and the
   * 5 Invoice Challenge never use it.
   */
  ai: {
    provider: 'gemini';
    apiKey: Secret;
    model: string;
    /** Tried in turn when the main model is busy or not available. */
    backupModels: string[];
  } | null;
  cloudOcr: {
    provider: 'textract';
    region: string;
    accessKeyId: Secret;
    secretAccessKey: Secret;
  } | null;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'silent';
  /** Proxy hops to trust for the client address (rate limiting). 0 = none. */
  trustProxy: number;
  limits: {
    maxUploadBytes: number;
    maxJsonBodyBytes: number;
    maxPdfPages: number;
    maxImageSide: number;
    maxImagePixels: number;
  };
  rateLimits: {
    uploadsPerMinute: number;
    processingPerMinute: number;
    devPerMinute: number;
    loginPerMinute: number;
  };
  jobs: { leaseMs: number; shutdownGraceMs: number };
  /** The built web app served from this origin (production client instances), or null. */
  web: { dist: string | null };
  /** The deployed commit (RAILWAY_GIT_COMMIT_SHA), for GET /api/v1/health; null when unknown. */
  release: string | null;
  /**
   * The 5 Invoice Challenge (acquisition): off unless VEYRA_CHALLENGE=true. Prospects' invoices
   * are checked in isolated workspaces under `<dataDir>/challenges` and deleted `resultsHours`
   * after the prospect has seen the full results, and in any case after `retentionDays`.
   */
  challenge: {
    retentionDays: number;
    resultsHours: number;
    /** New challenges per internet address per day. */
    perAddressLimit: number;
    /** How prospects' scans are read: 'cloud' (the cloud reader, when it is on) or 'local'. */
    reader: 'cloud' | 'local';
    dailyLimit: number;
    /** "Book a walkthrough" opens this; null: the request is recorded and the team follows up. */
    bookingUrl: string | null;
    /** The Veyrafy team is told here when a challenge completes or asks for a walkthrough. */
    notifyEmail: string | null;
  } | null;
  /** Outbound e-mail (challenge follow-up); null: nothing is sent, and that is recorded. */
  email: { provider: 'resend'; apiKey: Secret; from: string } | null;
  /**
   * Spreadsheet registers: Google Sheets read through Veyrafy's own service account (read-only;
   * the business shares its sheet with it). Off unless VEYRA_GOOGLE_SERVICE_ACCOUNT holds the
   * account's JSON key. `refreshMinutes`: a connected sheet older than this is read again before
   * an invoice is checked against it.
   */
  sheets: { serviceAccount: Secret | null; refreshMinutes: number };
  /**
   * The business's own ERP over its API (docs/ERP-API.md). `secretsKey` encrypts the connection's
   * credentials at rest (without it none can be saved); the connection is synced every
   * `syncMinutes` and checks wait when its records are older than `maxAgeMinutes`. `sampleErp`
   * offers the built-in Sample ERP (for showing prospects, e.g. dev.veyrafy.com).
   */
  /** The Client Invoice Verification API (docs/VERIFY-API.md): off unless VEYRA_VERIFY_API=true. */
  verifyApi: boolean;
  erpApi: {
    secretsKey: Secret | null;
    /** VEYRA_SECRETS_KEYS_PREVIOUS: earlier keys, still read during a rotation. Never logged. */
    previousSecretsKeys: Secret | null;
    syncMinutes: number;
    maxAgeMinutes: number;
    sampleErp: boolean;
  };
}

type Env = Readonly<Record<string, string | undefined>>;

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const postgresUrl = z
  .string()
  .max(2048)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'postgres:' || u.protocol === 'postgresql:') && u.hostname !== '';
    } catch {
      return false;
    }
  });
/** A comma-separated list of exact origins (scheme://host[:port]); never "*" or a path. */
const origins = z
  .string()
  .max(2000)
  .transform((v) => v.split(',').map((o) => o.trim()))
  .refine((list) =>
    list.every((o) => {
      try {
        const u = new URL(o);
        return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === o;
      } catch {
        return false;
      }
    }),
  );

/** Every variable Veyra reads, with its rule. Secrets are marked so they are never echoed. */
const VARS = {
  VEYRA_ENV: z.enum(ENVIRONMENTS),
  VEYRA_API_HOST: z.string().min(1).max(255),
  VEYRA_API_PORT: int(1, 65_535),
  // The port most hosting platforms assign (Render, Railway, Fly, Heroku-style); VEYRA_API_PORT wins.
  PORT: int(1, 65_535),
  VEYRA_DATA_DIR: z.string().min(1),
  // Never echoed: it usually contains the database password.
  DATABASE_URL: postgresUrl,
  DATABASE_MIGRATION_URL: postgresUrl,
  VEYRA_DB_REQUIRE_TLS: bool,
  VEYRA_ORGANIZATION_NAME: z.string().trim().min(1).max(120),
  VEYRA_PUBLIC_ORIGIN: origins,
  VEYRA_CORS_ORIGINS: origins,
  VEYRA_COOKIE_SECURE: bool,
  VEYRA_SESSION_IDLE_MINUTES: int(5, 24 * 60),
  VEYRA_SESSION_ABSOLUTE_HOURS: int(1, 24 * 30),
  // Never echoed.
  VEYRA_DEMO_PIN: z.string().regex(/^\d{4,12}$/),
  VEYRA_DB_POOL_MAX: int(1, 200),
  VEYRA_DB_CONNECT_TIMEOUT_MS: int(100, 120_000),
  VEYRA_DB_STATEMENT_TIMEOUT_MS: int(100, 3_600_000),
  VEYRA_MIGRATE_ON_START: bool,
  VEYRA_STORAGE_DIR: z.string().min(1),
  VEYRA_ERP: z.enum(['fake']),
  VEYRA_DEMO: bool,
  VEYRA_DEMO_BUSINESS: z.enum(['brewery', 'manufacturing']),
  VEYRA_ALLOW_FIXTURE_EXTRACTOR: bool,
  VEYRA_AI_READER: z.enum(['off', 'gemini']),
  // The model, then any backups, comma-separated: "main-model, backup-model".
  VEYRA_AI_MODEL: z
    .string()
    .regex(/^\s*[a-z0-9][a-z0-9.-]{1,80}(\s*,\s*[a-z0-9][a-z0-9.-]{1,80}){0,3}\s*$/)
    .transform((v) => v.split(',').map((m) => m.trim())),
  VEYRA_AI_ALLOW_PRODUCTION: bool,
  // Never echoed.
  GEMINI_API_KEY: z.string().min(20).max(200),
  VEYRA_OCR: z.enum(['tesseract', 'textract']),
  // An AWS region name; Mumbai (ap-south-1) keeps Indian clients' documents in India.
  VEYRA_TEXTRACT_REGION: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/),
  VEYRA_OCR_ALLOW_PRODUCTION: bool,
  // Never echoed.
  AWS_ACCESS_KEY_ID: z.string().regex(/^[A-Z0-9]{16,128}$/),
  // Never echoed.
  AWS_SECRET_ACCESS_KEY: z.string().min(20).max(200),
  VEYRA_LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']),
  VEYRA_TRUST_PROXY: int(0, 10),
  VEYRA_MAX_UPLOAD_BYTES: int(1024, MAX_UPLOAD_BYTES),
  VEYRA_MAX_JSON_BODY_BYTES: int(1024, 10 * 1024 * 1024),
  VEYRA_MAX_PDF_PAGES: int(1, DOCUMENT_LIMITS.maxPdfPages),
  VEYRA_MAX_IMAGE_SIDE: int(100, DOCUMENT_LIMITS.maxImageSide),
  VEYRA_MAX_IMAGE_PIXELS: int(10_000, DOCUMENT_LIMITS.maxImagePixels),
  VEYRA_RATE_LIMIT_UPLOADS_PER_MINUTE: int(1, 10_000),
  VEYRA_RATE_LIMIT_PROCESSING_PER_MINUTE: int(1, 10_000),
  VEYRA_RATE_LIMIT_DEV_PER_MINUTE: int(1, 10_000),
  VEYRA_RATE_LIMIT_LOGIN_PER_MINUTE: int(1, 1_000),
  VEYRA_JOB_LEASE_MS: int(10_000, 24 * 60 * 60 * 1000),
  VEYRA_SHUTDOWN_GRACE_MS: int(0, 10 * 60 * 1000),
  // The built web app (apps/web/dist) this instance serves on its own origin; absent: /api only.
  VEYRA_WEB_DIST: z.string().min(1),
  // true: this process is the public website only (site.ts); read by main.ts before anything else.
  VEYRA_SITE_ONLY: bool,
  // The website's blog (docs/BLOG.md): its own database, editors' sign-in and the studio.
  VEYRA_BLOG: bool,
  // Google Analytics 4 measurement id (public, e.g. G-ABC123XYZ); loaded only after consent.
  VEYRA_GA4_MEASUREMENT_ID: z.string().regex(/^G-[A-Z0-9]{4,16}$/),
  // Google Search Console HTML-tag verification token (the content of its meta tag; public).
  VEYRA_GSC_VERIFICATION: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/),
  // The 5 Invoice Challenge (acquisition), and its follow-up e-mail.
  VEYRA_CHALLENGE: bool,
  VEYRA_CHALLENGE_RETENTION_DAYS: int(1, 365),
  VEYRA_CHALLENGE_RESULTS_HOURS: int(1, 720),
  VEYRA_CHALLENGE_PER_ADDRESS: int(1, 100),
  // 'ai' is the earlier name of 'cloud'.
  VEYRA_CHALLENGE_READER: z.enum(['cloud', 'ai', 'local']),
  VEYRA_CHALLENGE_DAILY_LIMIT: int(1, 10_000),
  VEYRA_CHALLENGE_NOTIFY_EMAIL: z.email().max(254),
  // Spreadsheet registers: Google's service-account JSON key (or base64 of it). Never echoed.
  VEYRA_GOOGLE_SERVICE_ACCOUNT: z.string().min(100).max(20_000),
  VEYRA_SHEETS_REFRESH_MINUTES: int(1, 24 * 60),
  // ERP API connections: 32 random bytes, base64 (openssl rand -base64 32). Never echoed.
  VEYRA_SECRETS_KEY: z
    .string()
    .trim()
    .refine((v) => Buffer.from(v, 'base64').length === 32, '32 random bytes, base64'),
  // Earlier VEYRA_SECRETS_KEY values during a rotation (comma-separated). Never echoed.
  VEYRA_SECRETS_KEYS_PREVIOUS: z
    .string()
    .trim()
    .refine(
      (v) =>
        v
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean)
          .every((p) => Buffer.from(p, 'base64').length === 32),
      'comma-separated keys, each 32 random bytes base64',
    ),
  // Encryption at rest for documents: `id:key` pairs, each key 32 random bytes base64. Never echoed.
  VEYRA_DATA_KEYS: z.string().trim().min(10).max(4000),
  VEYRA_DATA_KEY_ACTIVE: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/),
  VEYRA_ENCRYPT_REQUIRE: bool,
  VEYRA_VERIFY_API: bool,
  VEYRA_ERP_SYNC_MINUTES: int(5, 24 * 60),
  VEYRA_ERP_SYNC_MAX_AGE_MINUTES: int(5, 7 * 24 * 60),
  VEYRA_SAMPLE_ERP: bool,
  VEYRA_BOOKING_URL: z.url({ protocol: /^https$/ }).max(500),
  VEYRA_EMAIL_PROVIDER: z.enum(['off', 'resend']),
  // Never echoed.
  VEYRA_EMAIL_API_KEY: z.string().min(10).max(200),
  VEYRA_EMAIL_FROM: z.string().trim().min(3).max(200),
} as const;
type VarName = keyof typeof VARS;

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Veyrafy configuration is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/**
 * Reads and validates the configuration. Throws ConfigError listing every problem (variable names
 * and rules only; values are never included, since some are secrets).
 */
/** Reads variables by their rules, collecting problems (names and rules only, never values). */
function reader(env: Env, problems: string[]) {
  const read = <K extends VarName>(name: K): z.output<(typeof VARS)[K]> | undefined => {
    const raw = env[name];
    if (raw === undefined || raw === '') return undefined;
    const parsed = VARS[name].safeParse(raw);
    if (!parsed.success) {
      problems.push(`${name} is not valid (${describe(name)})`);
      return undefined;
    }
    return parsed.data as z.output<(typeof VARS)[K]>;
  };
  const require = <K extends VarName>(name: K, why: string) => {
    const value = read(name);
    if (value === undefined && !problems.some((p) => p.startsWith(`${name} `)))
      problems.push(`${name} is required ${why}`);
    return value;
  };
  // The environment: VEYRA_ENV, or production whenever NODE_ENV says production (never the
  // reverse: an unset VEYRA_ENV on a production host must not open the demo).
  const environment: Environment =
    read('VEYRA_ENV') ?? (env.NODE_ENV === 'production' ? 'production' : 'development');
  if (environment === 'production' && env.NODE_ENV !== 'production')
    problems.push('NODE_ENV must be production when VEYRA_ENV is production');
  return { read, require, environment, deployed: environment !== 'development' };
}

/** The web build directory: absolute outside development (it is a path inside the image). */
function webDist(
  read: ReturnType<typeof reader>['read'],
  deployed: boolean,
  problems: string[],
): string | null {
  const raw = read('VEYRA_WEB_DIST');
  if (raw === undefined) return null;
  if (deployed && !isAbsolute(raw))
    problems.push('VEYRA_WEB_DIST must be an absolute path outside development');
  return resolve(raw);
}

/**
 * The deployed commit, from the platform (Railway sets RAILWAY_GIT_COMMIT_SHA). Only a plain
 * commit hash is ever shown; anything else is treated as unknown, never echoed.
 */
function releaseOf(env: Env): string | null {
  const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim();
  return sha && /^[0-9a-f]{7,40}$/i.test(sha) ? sha.toLowerCase() : null;
}

export function loadConfig(env: Env, defaults: { dataDir: string }): VeyraConfig {
  const problems: string[] = [];
  const { read, require, environment, deployed } = reader(env, problems);
  if (read('VEYRA_SITE_ONLY'))
    problems.push(
      'VEYRA_SITE_ONLY is true: this service is the public website, which never starts the application (see docs/RUNBOOK-RAILWAY.md)',
    );

  const dataDirRaw = deployed
    ? require('VEYRA_DATA_DIR', `in ${environment}`)
    : (read('VEYRA_DATA_DIR') ?? defaults.dataDir);
  if (dataDirRaw !== undefined && deployed && !isAbsolute(dataDirRaw))
    problems.push('VEYRA_DATA_DIR must be an absolute path outside development');
  const dataDir = resolve(dataDirRaw ?? defaults.dataDir);

  const storageDirRaw = read('VEYRA_STORAGE_DIR');
  if (storageDirRaw !== undefined && deployed && !isAbsolute(storageDirRaw))
    problems.push('VEYRA_STORAGE_DIR must be an absolute path outside development');

  // Documents are encrypted at rest whenever keys are configured. Rolled out in two steps
  // (docs/SECURITY.md §23): without keys an instance still starts, and says so loudly at start and
  // in readiness; once VEYRA_ENCRYPT_REQUIRE is set, missing keys refuse the start.
  const dataKeys = read('VEYRA_DATA_KEYS');
  const dataKeyActive = read('VEYRA_DATA_KEY_ACTIVE');
  let encryption: StorageConfig['encryption'] = null;
  if (dataKeys) {
    if (!dataKeyActive) problems.push('VEYRA_DATA_KEY_ACTIVE is required with VEYRA_DATA_KEYS');
    else
      try {
        Keyring.parse(dataKeys, dataKeyActive);
        encryption = {
          keys: new Secret(dataKeys),
          activeId: dataKeyActive,
          requireEncrypted: read('VEYRA_ENCRYPT_REQUIRE') ?? false,
        };
      } catch (e) {
        // KeyringError messages name ids only, never a key.
        problems.push(e instanceof KeyringError ? e.message : 'VEYRA_DATA_KEYS is not valid');
      }
  } else if (read('VEYRA_ENCRYPT_REQUIRE'))
    problems.push(
      'VEYRA_ENCRYPT_REQUIRE is true but VEYRA_DATA_KEYS and VEYRA_DATA_KEY_ACTIVE are not set: documents must be encrypted at rest (docs/SECURITY.md §23)',
    );

  const erp = deployed ? require('VEYRA_ERP', `in ${environment}`) : (read('VEYRA_ERP') ?? 'fake');
  const demo = read('VEYRA_DEMO') ?? !deployed;
  const allowFixtureExtractor = read('VEYRA_ALLOW_FIXTURE_EXTRACTOR') ?? false;
  if (environment === 'production') {
    if (demo) problems.push('VEYRA_DEMO must not be true in production');
    if (allowFixtureExtractor)
      problems.push('VEYRA_ALLOW_FIXTURE_EXTRACTOR must not be true in production');
  }

  const aiReader = read('VEYRA_AI_READER') ?? 'off';
  const geminiKey = read('GEMINI_API_KEY');
  if (aiReader === 'gemini' && !geminiKey)
    problems.push('GEMINI_API_KEY is required when VEYRA_AI_READER is gemini');
  if (aiReader === 'gemini' && environment === 'production' && !read('VEYRA_AI_ALLOW_PRODUCTION'))
    problems.push(
      'VEYRA_AI_READER sends invoices to Google: set VEYRA_AI_ALLOW_PRODUCTION=true only once the client has agreed',
    );

  const ocr = read('VEYRA_OCR') ?? 'tesseract';
  const textractRegion = read('VEYRA_TEXTRACT_REGION') ?? 'ap-south-1';
  const awsKeyId = read('AWS_ACCESS_KEY_ID');
  const awsSecret = read('AWS_SECRET_ACCESS_KEY');
  if (ocr === 'textract' && (!awsKeyId || !awsSecret))
    problems.push(
      'AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required when VEYRA_OCR is textract',
    );
  if (ocr === 'textract' && environment === 'production' && !read('VEYRA_OCR_ALLOW_PRODUCTION'))
    problems.push(
      'VEYRA_OCR=textract sends scanned pages to AWS: set VEYRA_OCR_ALLOW_PRODUCTION=true only once the client has agreed',
    );
  const migrateOnStart = read('VEYRA_MIGRATE_ON_START') ?? environment !== 'production';
  const databaseUrl = deployed
    ? require('DATABASE_URL', `in ${environment} (the PostgreSQL database)`)
    : read('DATABASE_URL');
  const migrationUrl = read('DATABASE_MIGRATION_URL');
  // Remote PostgreSQL in production must use TLS (sslmode in the URL), unless explicitly waived.
  if (environment === 'production' && (read('VEYRA_DB_REQUIRE_TLS') ?? true))
    for (const [name, url] of [
      ['DATABASE_URL', databaseUrl],
      ['DATABASE_MIGRATION_URL', migrationUrl],
    ] as const)
      if (url && !tlsOrLocal(url))
        problems.push(
          `${name} must set sslmode=verify-full (or require) for a database on another host in production`,
        );

  // Sign-in and browser origins (Phase 6C).
  const organizationName = deployed
    ? require('VEYRA_ORGANIZATION_NAME', `in ${environment}`)
    : read('VEYRA_ORGANIZATION_NAME');
  const publicOrigins = deployed
    ? require('VEYRA_PUBLIC_ORIGIN', `in ${environment} (the https:// address users open)`)
    : (read('VEYRA_PUBLIC_ORIGIN') ?? DEV_ORIGINS);
  const corsOrigins = read('VEYRA_CORS_ORIGINS') ?? [];
  const cookieSecure = read('VEYRA_COOKIE_SECURE') ?? deployed;
  if (environment === 'production') {
    if (!cookieSecure) problems.push('VEYRA_COOKIE_SECURE must not be false in production');
    if ([...(publicOrigins ?? []), ...corsOrigins].some((o) => !o.startsWith('https://')))
      problems.push('VEYRA_PUBLIC_ORIGIN and VEYRA_CORS_ORIGINS must be https:// in production');
  }
  const idleMinutes = read('VEYRA_SESSION_IDLE_MINUTES') ?? 30;
  const absoluteHours = read('VEYRA_SESSION_ABSOLUTE_HOURS') ?? 12;
  if (idleMinutes > absoluteHours * 60)
    problems.push(
      'VEYRA_SESSION_IDLE_MINUTES must not be longer than VEYRA_SESSION_ABSOLUTE_HOURS',
    );
  const demoPin = read('VEYRA_DEMO_PIN');
  const demoOn = demo && environment !== 'production';
  if (demoOn && deployed && !demoPin)
    problems.push(`VEYRA_DEMO_PIN is required when VEYRA_DEMO is true in ${environment}`);

  const config: VeyraConfig = {
    environment,
    organizationName: organizationName ?? 'Toit',
    host: read('VEYRA_API_HOST') ?? '127.0.0.1',
    port: read('VEYRA_API_PORT') ?? read('PORT') ?? 8787,
    dataDir,
    database: {
      url: databaseUrl ? new Secret(databaseUrl) : null,
      migrationUrl: migrationUrl ? new Secret(migrationUrl) : null,
      pool: {
        max: read('VEYRA_DB_POOL_MAX') ?? 10,
        connectTimeoutMs: read('VEYRA_DB_CONNECT_TIMEOUT_MS') ?? 5_000,
        statementTimeoutMs: read('VEYRA_DB_STATEMENT_TIMEOUT_MS') ?? 30_000,
      },
    },
    migrateOnStart,
    storage: {
      kind: 'local',
      dir: resolve(storageDirRaw ?? resolve(dataDir, 'uploads')),
      encryption,
    },
    erp: { kind: erp ?? 'fake' },
    auth: {
      session: { idleMs: idleMinutes * 60_000, absoluteMs: absoluteHours * 3_600_000 },
      cookieSecure,
      // The development default is the published demo PIN; any deployed demo sets its own.
      demoPin: demoOn ? new Secret(demoPin ?? '8824') : null,
    },
    http: { publicOrigins: publicOrigins ?? [], corsOrigins },
    demo,
    demoBusiness: read('VEYRA_DEMO_BUSINESS') ?? 'brewery',
    allowFixtureExtractor,
    ai:
      aiReader === 'gemini' && geminiKey
        ? {
            provider: 'gemini',
            apiKey: new Secret(geminiKey),
            model: read('VEYRA_AI_MODEL')?.[0] ?? 'gemini-2.5-pro',
            backupModels: read('VEYRA_AI_MODEL')?.slice(1) ?? [],
          }
        : null,
    cloudOcr:
      ocr === 'textract' && awsKeyId && awsSecret
        ? {
            provider: 'textract',
            region: textractRegion,
            accessKeyId: new Secret(awsKeyId),
            secretAccessKey: new Secret(awsSecret),
          }
        : null,
    logLevel: read('VEYRA_LOG_LEVEL') ?? (deployed ? 'info' : 'warn'),
    trustProxy: read('VEYRA_TRUST_PROXY') ?? 0,
    limits: {
      maxUploadBytes: read('VEYRA_MAX_UPLOAD_BYTES') ?? MAX_UPLOAD_BYTES,
      maxJsonBodyBytes: read('VEYRA_MAX_JSON_BODY_BYTES') ?? 1024 * 1024,
      maxPdfPages: read('VEYRA_MAX_PDF_PAGES') ?? DOCUMENT_LIMITS.maxPdfPages,
      maxImageSide: read('VEYRA_MAX_IMAGE_SIDE') ?? DOCUMENT_LIMITS.maxImageSide,
      maxImagePixels: read('VEYRA_MAX_IMAGE_PIXELS') ?? DOCUMENT_LIMITS.maxImagePixels,
    },
    rateLimits: {
      uploadsPerMinute: read('VEYRA_RATE_LIMIT_UPLOADS_PER_MINUTE') ?? 60,
      processingPerMinute: read('VEYRA_RATE_LIMIT_PROCESSING_PER_MINUTE') ?? 120,
      devPerMinute: read('VEYRA_RATE_LIMIT_DEV_PER_MINUTE') ?? 60,
      loginPerMinute: read('VEYRA_RATE_LIMIT_LOGIN_PER_MINUTE') ?? 10,
    },
    jobs: {
      leaseMs: read('VEYRA_JOB_LEASE_MS') ?? 5 * 60 * 1000,
      shutdownGraceMs: read('VEYRA_SHUTDOWN_GRACE_MS') ?? 25_000,
    },
    web: { dist: webDist(read, deployed, problems) },
    release: releaseOf(env),
    challenge: read('VEYRA_CHALLENGE')
      ? {
          retentionDays: read('VEYRA_CHALLENGE_RETENTION_DAYS') ?? 30,
          resultsHours: read('VEYRA_CHALLENGE_RESULTS_HOURS') ?? 24,
          dailyLimit: read('VEYRA_CHALLENGE_DAILY_LIMIT') ?? 20,
          perAddressLimit: read('VEYRA_CHALLENGE_PER_ADDRESS') ?? 3,
          reader: read('VEYRA_CHALLENGE_READER') === 'local' ? 'local' : 'cloud',
          bookingUrl: read('VEYRA_BOOKING_URL') ?? null,
          notifyEmail: read('VEYRA_CHALLENGE_NOTIFY_EMAIL') ?? null,
        }
      : null,
    email: emailOf(read, problems),
    sheets: {
      serviceAccount: googleAccountOf(read('VEYRA_GOOGLE_SERVICE_ACCOUNT'), problems),
      refreshMinutes: read('VEYRA_SHEETS_REFRESH_MINUTES') ?? 15,
    },
    verifyApi: read('VEYRA_VERIFY_API') ?? false,
    erpApi: {
      secretsKey: secretsKeyOf(read('VEYRA_SECRETS_KEY')),
      previousSecretsKeys: secretsKeyOf(read('VEYRA_SECRETS_KEYS_PREVIOUS')),
      syncMinutes: read('VEYRA_ERP_SYNC_MINUTES') ?? 30,
      maxAgeMinutes: read('VEYRA_ERP_SYNC_MAX_AGE_MINUTES') ?? 60,
      sampleErp: read('VEYRA_SAMPLE_ERP') ?? false,
    },
  };
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/** The public website process (VEYRA_SITE_ONLY=true): static files and headers, nothing else. */
export interface SiteConfig {
  environment: Environment;
  host: string;
  port: number;
  /** The built web app to serve. Required: the website is nothing but that build. */
  webDist: string;
  /** HSTS (the site is served over HTTPS whenever deployed). */
  hsts: boolean;
  trustProxy: number;
  logLevel: VeyraConfig['logLevel'];
  release: string | null;
  /** Public analytics settings (never secrets): GA4 loads only after a visitor consents. */
  analytics: { ga4MeasurementId: string | null; gscVerification: string | null };
  /** The blog (VEYRA_BLOG=true): its database and the editors' sign-in. Null: no blog. */
  blog: SiteBlogConfig | null;
}

export interface SiteBlogConfig {
  /** Null only in development: the embedded engine in `<dataDir>/pgdata`. */
  database: VeyraConfig['database'];
  dataDir: string;
  migrateOnStart: boolean;
  session: { idleMs: number; absoluteMs: number };
  cookieSecure: boolean;
  /** Where editors open the studio (state-changing requests from elsewhere are refused). */
  publicOrigins: string[];
  loginPerMinute: number;
}

/**
 * Configuration for the website process. Without VEYRA_BLOG it reads ONLY what a static website
 * needs: no database, storage, ERP, sign-in or job settings are read or required (DATABASE_URL may
 * be absent). With VEYRA_BLOG=true it also reads the blog's database and the editors' sign-in.
 */
export function loadSiteConfig(env: Env): SiteConfig {
  const problems: string[] = [];
  const { read, require, environment, deployed } = reader(env, problems);
  require('VEYRA_WEB_DIST', '(the built web app the website serves)');
  const dist = webDist(read, deployed, problems);
  const config: SiteConfig = {
    environment,
    host: read('VEYRA_API_HOST') ?? '127.0.0.1',
    port: read('VEYRA_API_PORT') ?? read('PORT') ?? 8787,
    webDist: dist ?? '',
    hsts: deployed,
    trustProxy: read('VEYRA_TRUST_PROXY') ?? 0,
    logLevel: read('VEYRA_LOG_LEVEL') ?? (deployed ? 'info' : 'warn'),
    release: releaseOf(env),
    analytics: {
      ga4MeasurementId: read('VEYRA_GA4_MEASUREMENT_ID') ?? null,
      gscVerification: read('VEYRA_GSC_VERIFICATION') ?? null,
    },
    blog: read('VEYRA_BLOG')
      ? siteBlogConfig(read, require, environment, deployed, problems)
      : null,
  };
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/**
 * The website's blog: its own PostgreSQL database (the same schema and migrations as every
 * Veyrafy database) and sign-in for Veyrafy's editors, with the application's production rules
 * (TLS to a remote database, secure cookies, https origins).
 */
function siteBlogConfig(
  read: ReturnType<typeof reader>['read'],
  require: ReturnType<typeof reader>['require'],
  environment: Environment,
  deployed: boolean,
  problems: string[],
): SiteBlogConfig {
  const url = deployed
    ? require('DATABASE_URL', `when VEYRA_BLOG is true in ${environment} (the blog's database)`)
    : read('DATABASE_URL');
  const migrationUrl = read('DATABASE_MIGRATION_URL');
  if (environment === 'production' && (read('VEYRA_DB_REQUIRE_TLS') ?? true))
    for (const [name, value] of [
      ['DATABASE_URL', url],
      ['DATABASE_MIGRATION_URL', migrationUrl],
    ] as const)
      if (value && !tlsOrLocal(value))
        problems.push(
          `${name} must set sslmode=verify-full (or require) for a database on another host in production`,
        );
  const dataDirRaw = read('VEYRA_DATA_DIR');
  if (dataDirRaw !== undefined && deployed && !isAbsolute(dataDirRaw))
    problems.push('VEYRA_DATA_DIR must be an absolute path outside development');
  const publicOrigins = deployed
    ? require('VEYRA_PUBLIC_ORIGIN', `when VEYRA_BLOG is true in ${environment} (https://veyrafy.com)`)
    : (read('VEYRA_PUBLIC_ORIGIN') ?? DEV_ORIGINS);
  const cookieSecure = read('VEYRA_COOKIE_SECURE') ?? deployed;
  if (environment === 'production') {
    if (!cookieSecure) problems.push('VEYRA_COOKIE_SECURE must not be false in production');
    if ((publicOrigins ?? []).some((o) => !o.startsWith('https://')))
      problems.push('VEYRA_PUBLIC_ORIGIN must be https:// in production');
  }
  const idleMinutes = read('VEYRA_SESSION_IDLE_MINUTES') ?? 30;
  const absoluteHours = read('VEYRA_SESSION_ABSOLUTE_HOURS') ?? 12;
  if (idleMinutes > absoluteHours * 60)
    problems.push(
      'VEYRA_SESSION_IDLE_MINUTES must not be longer than VEYRA_SESSION_ABSOLUTE_HOURS',
    );
  return {
    database: {
      url: url ? new Secret(url) : null,
      migrationUrl: migrationUrl ? new Secret(migrationUrl) : null,
      pool: {
        max: read('VEYRA_DB_POOL_MAX') ?? 5,
        connectTimeoutMs: read('VEYRA_DB_CONNECT_TIMEOUT_MS') ?? 5_000,
        statementTimeoutMs: read('VEYRA_DB_STATEMENT_TIMEOUT_MS') ?? 30_000,
      },
    },
    dataDir: resolve(dataDirRaw ?? 'data/veyrafy-site'),
    migrateOnStart: read('VEYRA_MIGRATE_ON_START') ?? environment !== 'production',
    session: { idleMs: idleMinutes * 60_000, absoluteMs: absoluteHours * 3_600_000 },
    cookieSecure,
    publicOrigins: publicOrigins ?? [],
    loginPerMinute: read('VEYRA_RATE_LIMIT_LOGIN_PER_MINUTE') ?? 10,
  };
}

/** Whether this process is the public website (VEYRA_SITE_ONLY=true). */
export function isSiteOnly(env: Env): boolean {
  const parsed = VARS.VEYRA_SITE_ONLY.safeParse(env.VEYRA_SITE_ONLY ?? 'false');
  return parsed.success && parsed.data;
}

/**
 * The database the command-line tools (db:migrate, users, blog:seed) work on: the application's,
 * or on the website service the blog's (VEYRA_SITE_ONLY with VEYRA_BLOG). `site` tells the tools
 * which accounts belong there (on the website, Veyrafy's editors only).
 */
export function cliDatabase(
  env: Env,
  defaults: { dataDir: string },
): {
  site: boolean;
  database: VeyraConfig['database'];
  dataDir: string;
  session: { idleMs: number; absoluteMs: number };
} {
  if (isSiteOnly(env)) {
    const blog = loadSiteConfig(env).blog;
    if (!blog)
      throw new ConfigError([
        'VEYRA_BLOG is not true: this website service has no database (see docs/BLOG.md)',
      ]);
    return { site: true, database: blog.database, dataDir: blog.dataDir, session: blog.session };
  }
  const config = loadConfig(env, defaults);
  return {
    site: false,
    database: config.database,
    dataDir: config.dataDir,
    session: config.auth.session,
  };
}

/** Outbound e-mail: a provider needs its key and a sender address. */
function emailOf(
  read: ReturnType<typeof reader>['read'],
  problems: string[],
): VeyraConfig['email'] {
  const provider = read('VEYRA_EMAIL_PROVIDER') ?? 'off';
  if (provider === 'off') return null;
  const apiKey = read('VEYRA_EMAIL_API_KEY');
  const from = read('VEYRA_EMAIL_FROM');
  if (!apiKey) problems.push('VEYRA_EMAIL_API_KEY is required when VEYRA_EMAIL_PROVIDER is set');
  if (!from) problems.push('VEYRA_EMAIL_FROM is required when VEYRA_EMAIL_PROVIDER is set');
  return apiKey && from ? { provider, apiKey: new Secret(apiKey), from } : null;
}

/** What a variable must look like, for the startup error (never its value). */
function describe(name: VarName): string {
  const schema = VARS[name] as z.ZodType;
  if (schema instanceof z.ZodEnum) return `one of ${schema.options.join(', ')}`;
  if (name === 'DATABASE_URL' || name === 'DATABASE_MIGRATION_URL')
    return 'a postgres:// or postgresql:// URL';
  if (name.endsWith('_ORIGIN') || name.endsWith('_ORIGINS'))
    return 'comma-separated origins such as https://veyra.example.com, never *';
  if (name === 'VEYRA_DEMO_PIN') return '4 to 12 digits';
  if (name === 'VEYRA_SECRETS_KEY') return '32 random bytes, base64 (openssl rand -base64 32)';
  if (name === 'VEYRA_SECRETS_KEYS_PREVIOUS')
    return 'comma-separated earlier VEYRA_SECRETS_KEY values (each 32 random bytes, base64)';
  if (name === 'VEYRA_DATA_KEYS')
    return 'comma-separated id:key pairs, each key 32 random bytes base64 (openssl rand -base64 32)';
  if (name === 'VEYRA_DATA_KEY_ACTIVE') return 'one of the ids in VEYRA_DATA_KEYS';
  if (name === 'VEYRA_TEXTRACT_REGION') return 'an AWS region such as ap-south-1';
  if (name === 'AWS_ACCESS_KEY_ID') return 'an AWS access key id (capital letters and digits)';
  if (name === 'AWS_SECRET_ACCESS_KEY') return 'an AWS secret access key';
  if (name.endsWith('_URL')) return 'an http(s) URL';
  if (/(^|_)(PORT|BYTES|PAGES|SIDE|PIXELS|MINUTE|MINUTES|HOURS|MS|PROXY)$/.test(name))
    return 'a whole number in range';
  return 'see .env.example';
}

/** A summary safe to log and show in diagnostics: no secrets, no paths, no URLs. */
export function describeConfig(c: VeyraConfig) {
  return {
    environment: c.environment,
    database: c.database.url ? 'postgres' : 'embedded-postgres',
    storage: c.storage.encryption
      ? `${c.storage.kind}+encrypted:${c.storage.encryption.activeId}${c.storage.encryption.requireEncrypted ? ':required' : ''}`
      : c.storage.kind,
    erp: c.erp.kind,
    cookieSecure: c.auth.cookieSecure,
    cors: c.http.corsOrigins.length > 0,
    demo: c.demo,
    aiReader: c.ai ? `${c.ai.provider}:${[c.ai.model, ...c.ai.backupModels].join(',')}` : 'off',
    ocr: c.cloudOcr ? `${c.cloudOcr.provider}:${c.cloudOcr.region}` : 'tesseract',
    migrateOnStart: c.migrateOnStart,
    challenge: c.challenge !== null,
    email: c.email ? c.email.provider : 'off',
    googleSheets: c.sheets.serviceAccount !== null,
    erpApi: { secretsKey: c.erpApi.secretsKey !== null, sampleErp: c.erpApi.sampleErp },
    verifyApi: c.verifyApi,
  };
}

function secretsKeyOf(raw: string | undefined): Secret | null {
  return raw ? new Secret(raw) : null;
}

/** The service-account key, checked at start (an unreadable key is a configuration error). */
function googleAccountOf(raw: string | undefined, problems: string[]): Secret | null {
  if (!raw) return null;
  try {
    parseServiceAccount(raw);
  } catch (e) {
    // The message names the variable only; the key itself is never repeated.
    problems.push((e as Error).message);
    return null;
  }
  return new Secret(raw);
}

/** The Vite dev server and preview, on both loopback names. */
const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

/** The URL asks for TLS, or the database is on this machine (loopback or a Unix socket). */
function tlsOrLocal(url: string): boolean {
  const u = new URL(url);
  const mode = u.searchParams.get('sslmode');
  if (mode === 'require' || mode === 'verify-ca' || mode === 'verify-full') return true;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return (
    host === 'localhost' || host === '::1' || host.startsWith('127.') || host.startsWith('%2F')
  );
}
