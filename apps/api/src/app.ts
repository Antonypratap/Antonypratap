import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { guardCapabilities, type ErpConnector } from '@veyra/erp-connector';
import { FakeErpConnector, type FakeErpBusiness } from '@veyra/fake-erp';
import {
  DemoRoutedExtractor,
  FallbackOcr,
  FixtureExtractor,
  GeminiExtractor,
  LocalDocumentExtractor,
  TesseractOcr,
  TextractOcr,
  type Extractor,
  type TextractOptions,
} from '@veyra/extractor';
import { configureDocumentLimits, type ConfigurableDocumentLimits } from '@veyra/extractor';
import type { Environment } from './config';
import { openVeyraDb } from './db/open';
import * as t from './db/schema';
import { readinessCheck } from './http/health';
import type { RateBucket } from './http/rate-limit';
import { buildServer } from './http/server';
import type { SheetsReader } from './sources/sheets';
import { sessionCookieName } from './http/access';
import { LocalDocumentStorage, type DocumentStorage } from './storage';
import { SessionStore } from './auth/sessions';
import { timedErp, timedOcr } from './perf/timing';
import { Users } from './auth/users';
import { CommercialAdmin } from './commercial/admin';
import type { Secret } from './secret';
import { JobRunner } from './workflow/runner';
import { ChallengeService } from './challenge/service';
import { ChallengeWorkspaces } from './challenge/workspaces';
import { noEmail, type EmailSender } from './challenge/email';
import type { WebFiles } from './http/web-static';
import { DEFAULT_SETTINGS, DEMO_SETTINGS, Veyra } from './workflow/veyra';
import { ErpApi } from './erp-api/service';
import { switchableErp } from './erp-api/switchable';
import { ApiClients } from './verify/clients';
import { VerificationService } from './verify/service';
import { ErpConfigurationError } from '@veyra/erp-connector';
import { networkTransport, type HttpPolicy, type Transport } from './erp-api/http';
import { SAMPLE_BASE_URL, sampleErpTransport } from './erp-api/sample/api';
import { sampleErp } from './erp-api/sample/data';
import type { Profile } from './erp-api/profile';

export interface AppConfig {
  dataDir: string;
  /** Seed demo settings (automatic POs below ₹25,000) and allow resetting the demo. */
  demo: boolean;
  /**
   * The demo's sample business (docs/DEMO.md): its ERP seed and its scenario documents. Default
   * `manufacturing`, the test suite's seed; deployments take VEYRA_DEMO_BUSINESS (default brewery).
   */
  demoBusiness?: FakeErpBusiness;
  allowFixtureExtractor: boolean;
  nodeEnv: string | undefined;
  /**
   * The cloud reader for scans and photos (AWS Textract, VEYRA_OCR=textract); Tesseract on this
   * server reads whenever it cannot. Off when absent. `client` is for tests only.
   */
  cloudOcr?: TextractOptions | null;
  /**
   * The AI vision reader (Gemini) for the product's own screens; the scan reader above is its
   * fallback. Off when absent. Never used by the Verify API or the 5 Invoice Challenge.
   */
  ai?: { apiKey: string; model: string; backupModels?: string[]; fetch?: typeof fetch } | null;
  /** Tests only: wraps the ERP connector (e.g. the scripted connector that injects failures). */
  wrapErp?: (erp: ErpConnector) => ErpConnector;
  /** Tests only: replaces the real document extractor. */
  documentExtractor?: Extractor & { close?: () => Promise<void> };
  clock?: () => Date;
  /** Phase 6: the deployment. Defaults to production when NODE_ENV is, else development. */
  environment?: Environment;
  /** Document storage. Defaults to `<dataDir>/uploads` on the local filesystem. */
  storage?: DocumentStorage;
  /**
   * Storage for another folder (an Invoice Challenge workspace), with the same protection as
   * `storage` (encrypted at rest when it is). Defaults to the local filesystem.
   */
  storageFor?: (dir: string) => DocumentStorage;
  /** Apply pending migrations on open (default true; production runs `db:migrate` instead). */
  migrate?: boolean;
  /**
   * The Veyra application database (PostgreSQL). `url` is required outside development; without
   * it, development uses the embedded engine in `<dataDir>/pgdata`. Tests always pass a URL.
   */
  database?: {
    url?: string | null;
    pool?: { max?: number; connectTimeoutMs?: number; statementTimeoutMs?: number };
  };
  /** Structured logger; absent: silent. */
  log?: Logger;
  /** Invoices read at the same time as soon as they are uploaded (0 or absent: one at a time). */
  readAhead?: number;
  limits?: { maxUploadBytes: number; maxJsonBodyBytes: number } & ConfigurableDocumentLimits;
  rateLimits?: Record<RateBucket, number>;
  trustProxy?: number;
  jobs?: { leaseMs: number; shutdownGraceMs: number };
  /** The organization this deployment serves (Phase 6C). */
  organizationName?: string;
  /** The built web app, served from the API's own origin (production client instances). */
  web?: WebFiles | null;
  /** The deployed commit (RAILWAY_GIT_COMMIT_SHA), shown by GET /api/v1/health. */
  release?: string | null;
  /**
   * Sign-in (Phase 6C). Defaults suit development and tests only: 30 min idle, 12 h absolute,
   * cookie not Secure (plain http on localhost), the Vite dev origins.
   */
  auth?: {
    session?: { idleMs: number; absoluteMs: number };
    cookieSecure?: boolean;
    demoPin?: Secret | null;
    publicOrigins?: readonly string[];
    corsOrigins?: readonly string[];
  };
  /** The 5 Invoice Challenge (acquisition); absent: off (its routes do not exist). */
  challenge?: {
    retentionDays?: number;
    /** Hours the invoices are kept after the full results are shown (default 24). */
    resultsHours?: number;
    dailyLimit?: number;
    /** New challenges per internet address per day (default 3). */
    perAddressLimit?: number;
    /** 'local': prospects' scans are read on Veyrafy's server even when the cloud reader is on. */
    reader?: 'cloud' | 'local';
    bookingUrl?: string | null;
    notifyEmail?: string | null;
    /** Tests only: how long an idle workspace stays open. */
    idleMs?: number;
  } | null;
  /** Outbound e-mail; absent: nothing is sent (recorded as not configured). */
  email?: EmailSender | null;
  /**
   * Spreadsheet registers: Google Sheets access (absent or null: uploads only) and the refresh
   * interval before checks (default 15 minutes).
   */
  sheets?: { reader: SheetsReader | null; refreshMinutes?: number } | null;
  /**
   * The business's own ERP over its API (docs/ERP-API.md). Absent: defaults (no secrets key, so
   * no credentials can be saved). Never used in demo mode, which always uses the built-in records.
   */
  /** The Client Invoice Verification API (VEYRA_VERIFY_API); off unless set. */
  verifyApi?: boolean;
  erpApi?: {
    secretsKey: Secret | null;
    /** Earlier credential keys, still read during a rotation. */
    previousSecretsKeys?: Secret | null;
    syncMinutes?: number;
    maxAgeMinutes?: number;
    /** The built-in Sample ERP (for showing prospects); off unless set. */
    sampleErp?: boolean;
    http?: Partial<HttpPolicy>;
    /** Tests only: the transport for a profile (e.g. an in-memory ERP). */
    transportFor?: (profile: Profile, policy: HttpPolicy) => Transport;
  } | null;
}

const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

/** The cloud reader as named to clients and prospects, with where it reads. */
export function textractProvider(region: string): string {
  const place: Record<string, string> = { 'ap-south-1': 'Mumbai', 'ap-south-2': 'Hyderabad' };
  return `Amazon Web Services (Textract, ${place[region] ?? region})`;
}

/**
 * The real, local document extractor reads every document. In the demo (never in production), the
 * demo's own sample invoices keep their scripted reading so the DEMO.md scenarios stay exact.
 */
function makeExtractor(
  mode: string,
  config: AppConfig,
): {
  extractor: Extractor & { close?: () => Promise<void> };
  /** The real reader, never the demo's scripted one. */
  real: Extractor;
  /** The real reader without the AI reader (the 5 Invoice Challenge reads with it). */
  scans: Extractor;
  /** The local reader alone (Veyrafy's own server; never a cloud service). */
  local: Extractor;
  warmUp: () => Promise<void>;
  cloudOcr: TextractOcr | null;
  aiReader: GeminiExtractor | null;
} {
  // OCR is timed on its own (docs/PERFORMANCE.md); the engine is unchanged. One Tesseract serves
  // both the local reader and the cloud reader's fallback.
  const tesseract = timedOcr(new TesseractOcr());
  const local = config.documentExtractor ? null : new LocalDocumentExtractor({ ocr: tesseract });
  const warmUp = () => (local ? local.warmUp({ ocr: true }) : Promise.resolve());
  const base: Extractor & { close?: () => Promise<void> } =
    config.documentExtractor ?? (local as LocalDocumentExtractor);
  // With the cloud reader, scans and photos go to AWS Textract first; Tesseract reads any page it
  // cannot. PDFs with a text layer are read here either way.
  const cloudOcr = config.cloudOcr && local ? new TextractOcr(config.cloudOcr) : null;
  const scans: Extractor & { close?: () => Promise<void> } = cloudOcr
    ? new LocalDocumentExtractor({ ocr: new FallbackOcr(timedOcr(cloudOcr), tesseract) })
    : base;
  // The AI reader reads first; the scan reader is its fallback (and closes with it).
  const aiReader = config.ai
    ? new GeminiExtractor({
        apiKey: config.ai.apiKey,
        model: config.ai.model,
        backupModels: config.ai.backupModels ?? [],
        fallback: scans,
        ...(config.ai.fetch ? { fetch: config.ai.fetch } : {}),
      })
    : null;
  const real: Extractor & { close?: () => Promise<void> } = aiReader
    ? Object.assign(aiReader, { close: () => scans.close?.() ?? Promise.resolve() })
    : scans;
  const environment = environmentOf(config);
  const demo = (mode === 'demo' || mode === 'fixture') && environment !== 'production';
  if (!demo || !config.allowFixtureExtractor)
    return { extractor: real, real, scans, local: base, warmUp, cloudOcr, aiReader };
  const fixture = new FixtureExtractor({
    allow: config.allowFixtureExtractor,
    nodeEnv: environment,
  });
  return {
    extractor: Object.assign(new DemoRoutedExtractor(fixture, real), {
      close: () => real.close?.() ?? Promise.resolve(),
    }),
    real,
    scans,
    local: base,
    warmUp,
    cloudOcr,
    aiReader,
  };
}

/**
 * Composition root: the only place that knows the ERP is the fake ERP and which extractor reads
 * documents. Everything else sees the ErpConnector and Extractor ports.
 */
function environmentOf(config: AppConfig): Environment {
  return config.environment ?? (config.nodeEnv === 'production' ? 'production' : 'development');
}

export async function createApp(config: AppConfig) {
  const environment = environmentOf(config);
  // Production never runs the demo, whatever the caller says (config validation refuses it too).
  const demoMode = config.demo && environment !== 'production';
  if (config.limits) configureDocumentLimits(config.limits);
  mkdirSync(config.dataDir, { recursive: true });
  const url = config.database?.url ?? null;
  if (!url && environment !== 'development')
    throw new Error('The Veyrafy database URL (DATABASE_URL) is required outside development.');
  if (!url && process.env.VITEST)
    throw new Error('Tests run against PostgreSQL: pass a database URL (see TEST_DATABASE_URL).');
  const database = await openVeyraDb({
    url,
    pgliteDir: join(config.dataDir, 'pgdata'),
    migrate: config.migrate ?? true,
    ...(config.database?.pool ? { pool: config.database.pool } : {}),
  });
  const db = database.db;
  const demoBusiness = config.demoBusiness ?? 'manufacturing';
  const erp = FakeErpConnector.open({
    filename: join(config.dataDir, 'fake_erp.db'),
    business: demoBusiness,
    ...(config.clock ? { clock: config.clock } : {}),
  });
  const initialSettings = demoMode ? DEMO_SETTINGS : DEFAULT_SETTINGS;
  const storage = config.storage ?? new LocalDocumentStorage(join(config.dataDir, 'uploads'));
  const {
    extractor,
    scans: scanExtractor,
    local: localExtractor,
    warmUp: warmUpExtractor,
    cloudOcr,
    aiReader,
  } = makeExtractor(initialSettings.extractorMode, config);
  // The workflow sees only the ErpConnector port, behind the capability guard: an operation the
  // connector does not declare is UNSUPPORTED, never a silent fallback (ARCHITECTURE §17).
  // Every connector call is timed (ERP_LOOKUP / ERP_WRITE) without changing the contract.
  // The business's own ERP over its API, when the admin connects it and chooses to use it for
  // checks (never in demo mode). Until then, and after "switch back", the built-in records serve.
  const sampleOn = config.erpApi?.sampleErp === true;
  // The Sample ERP's records come from the demo seed of the built-in records (made up).
  const sample = () =>
    sampleErp(() => {
      const seed = FakeErpConnector.open({
        filename: ':memory:',
        reset: 'demo',
        business: 'manufacturing',
        clock: () => new Date('2026-09-01T04:30:00.000Z'),
      });
      return { connector: seed, close: () => seed.close() };
    });
  const isSample = (baseUrl: string | undefined) => baseUrl === SAMPLE_BASE_URL;
  let erpApiRef: ErpApi | null = null;
  const erpApi = demoMode
    ? null
    : (erpApiRef = new ErpApi({
        db,
        now: () => (config.clock ? config.clock() : new Date()).toISOString(),
        secretsKey: config.erpApi?.secretsKey ?? null,
        previousSecretsKeys: config.erpApi?.previousSecretsKeys ?? null,
        // The business the invoices are addressed to: the Sample ERP's own made-up company while
        // that is the connection, otherwise this Veyrafy's company.
        company: async () =>
          sampleOn && isSample((await erpApiRef?.profile())?.profile.baseUrl)
            ? (await sample()).company
            : erp.getCompany(),
        ...(config.erpApi?.maxAgeMinutes ? { maxAgeMinutes: config.erpApi.maxAgeMinutes } : {}),
        // Plain http and local addresses only in development; never in production.
        http: {
          allowHttp: environment === 'development',
          allowPrivate: environment === 'development',
          ...config.erpApi?.http,
        },
        transportFor:
          config.erpApi?.transportFor ??
          ((profile, policy) => {
            if (!isSample(profile.baseUrl)) return networkTransport(policy);
            // The built-in Sample ERP answers inside Veyrafy (no network), only where it is on.
            if (!sampleOn) return () => Promise.reject(new ErpConfigurationError());
            const data = sample();
            return async (req, signal) => {
              const { dataset } = await data;
              return sampleErpTransport(() => dataset)(req, signal);
            };
          }),
      }));
  await erpApi?.init();
  const chosen = erpApi ? switchableErp(erp, erpApi.connector, () => erpApi.isActive()) : erp;
  const connector = guardCapabilities(timedErp(config.wrapErp ? config.wrapErp(chosen) : chosen));
  const veyra = new Veyra({
    db,
    erp: connector,
    extractor,
    storage,
    ...(config.limits ? { maxUploadBytes: config.limits.maxUploadBytes } : {}),
    initialSettings,
    ...(config.clock ? { clock: config.clock } : {}),
    ...(config.organizationName ? { organizationName: config.organizationName } : {}),
    ...(config.log ? { log: config.log.child({ component: 'reader' }) } : {}),
    ...(config.readAhead ? { readAhead: config.readAhead } : {}),
  });
  await veyra.init();
  if (erpApi) {
    erpApi.attach(
      async (tx, event, detail, userId) =>
        await veyra.audit(
          tx,
          null,
          userId ? { type: 'user', userId } : { type: 'system' },
          event,
          detail as never,
        ),
      // After a sync: held invoices, and (when records changed) those waiting for a record to be
      // added in the ERP.
      async (changed) => {
        await veyra.recheckAfterErpSync(changed);
      },
    );
    // Checks against the ERP connection run only on up-to-date records.
    veyra.erpHold = async () => {
      if (!erpApi.isActive()) return null;
      await erpApi.refreshIfStale();
      const f = await erpApi.freshness();
      if (f.fresh) return null;
      return f.syncedAt
        ? `ERP records out of date (last complete sync ${f.syncedAt}; not current: ${f.stale.join(', ')})`
        : 'ERP records not synced yet';
    };
    veyra.erpProvenance = async (ids) => {
      if (!erpApi.isActive()) return [];
      return (await erpApi.provenance(ids)) as never;
    };
  }
  const sessions = new SessionStore(
    db,
    config.auth?.session ?? { idleMs: 30 * 60_000, absoluteMs: 12 * 3_600_000 },
    config.clock,
  );
  const users = new Users(db, sessions, veyra.organizationId, config.clock, veyra.entitlements);
  // Veyra Operations' commercial actions (Phase 8A), on the same entitlement service and cache.
  const commercial = new CommercialAdmin(db, veyra.entitlements, veyra.clock);
  // A fresh ERP file gets the DEMO.md seed.
  if ((await erp.listVendors()).length === 0 && demoMode) erp.reset('demo');
  // The Client Invoice Verification API (docs/VERIFY-API.md): only when switched on. It reads with
  // the local reader only (no AI service), whatever reader the product itself uses.
  const verify = config.verifyApi
    ? {
        clients: new ApiClients(db, () => veyra.now()),
        service: new VerificationService({
          db,
          storage,
          extractor: localExtractor,
          now: () => veyra.now(),
          maxUploadBytes: veyra.maxUploadBytes,
          minConfidenceBp: async () => (await veyra.settings()).confidenceMinBp,
          ...(config.log ? { log: config.log.child({ component: 'verify' }) } : {}),
        }),
      }
    : null;
  const runner = new JobRunner(veyra, {
    ...(config.log ? { logger: config.log.child({ component: 'jobs' }) } : {}),
    ...(config.jobs ? { leaseMs: config.jobs.leaseMs } : {}),
    ...(verify ? { extra: () => verify.service.processNext() } : {}),
  });
  if (config.log) {
    const log = config.log;
    veyra.onInternalError = (err, context) =>
      log.error({ ...context, err }, 'invoice failed on an internal error');
  }

  // Demo only (never registered in production): wipe Veyra's data and its stored documents.
  const resetDemo = async (mode: 'demo' | 'empty' = 'demo') => {
    await runner.shutdown(10_000);
    veyra.clearReadAhead();
    erp.reset(mode === 'empty' ? 'company-only' : 'demo');
    const keys = [
      ...(await db.select().from(t.documents)).map((d) => veyra.documentKey(d)),
      ...(
        await db.select({ filesJson: t.imports.filesJson, id: t.imports.id }).from(t.imports)
      ).flatMap((i) =>
        (JSON.parse(i.filesJson) as { key?: string; path?: string }[]).map(
          (f) => f.key ?? `imports/${i.id}/${(f.path ?? '').split(/[\\/]/).pop() ?? ''}`,
        ),
      ),
      ...(
        await db.select({ key: t.erpReceiptRecords.attachmentKey }).from(t.erpReceiptRecords)
      ).flatMap((r) => (r.key ? [r.key] : [])),
    ];
    for (const key of keys) await storage.delete(key).catch(() => undefined);
    await db.transaction(async (tx) => {
      for (const table of [
        'erp_receipt_records',
        'data_sources',
        'imports',
        'erp_writes',
        'jobs',
        'audit_events',
        'questions',
        'validation_results',
        'creation_actions',
        'match_results',
        'invoice_lines',
        'extracted_fields',
        'extractions',
        'invoices',
        'documents',
      ]) {
        await tx.execute(sql.raw(`DELETE FROM ${table}`));
      }
    });
    runner.start();
  };

  // The 5 Invoice Challenge: each prospect's invoices in their own isolated workspace, read by
  // the real reader (never the demo's scripted one) and checked by the same pipeline. With
  // reader 'local', prospects' documents never leave Veyrafy's server, whatever the demo uses.
  const challengeCloud = Boolean(cloudOcr) && config.challenge?.reader !== 'local';
  const challenge = config.challenge
    ? new ChallengeService({
        db,
        commercial,
        workspaces: new ChallengeWorkspaces({
          root: join(config.dataDir, 'challenges'),
          ...(config.storageFor ? { storage: config.storageFor } : {}),
          // Never the AI reader: prospects are told only of the cloud reader for scans.
          extractor: challengeCloud ? scanExtractor : localExtractor,
          erp: (filename, fresh) => {
            const store = FakeErpConnector.open({
              filename,
              ...(config.clock ? { clock: config.clock } : {}),
              ...(fresh ? { reset: 'company-only' as const } : {}),
            });
            return {
              connector: store,
              setCompany: (c) => store.setCompany(c),
              close: () => store.close(),
            };
          },
          ...(config.clock ? { clock: config.clock } : {}),
          ...(config.limits ? { maxUploadBytes: config.limits.maxUploadBytes } : {}),
          ...(config.challenge.idleMs ? { idleMs: config.challenge.idleMs } : {}),
          ...(config.log ? { log: config.log.child({ component: 'challenge-reader' }) } : {}),
        }),
        email: config.email ?? noEmail,
        ...(config.clock ? { clock: config.clock } : {}),
        ...(config.challenge.retentionDays
          ? { retentionDays: config.challenge.retentionDays }
          : {}),
        ...(config.challenge.dailyLimit ? { dailyLimit: config.challenge.dailyLimit } : {}),
        ...(config.challenge.resultsHours ? { resultsHours: config.challenge.resultsHours } : {}),
        ...(config.challenge.perAddressLimit
          ? { perAddressLimit: config.challenge.perAddressLimit }
          : {}),
        aiProvider: challengeCloud && cloudOcr ? textractProvider(cloudOcr.region) : null,
        publicOrigin: config.auth?.publicOrigins?.[0] ?? null,
        bookingUrl: config.challenge.bookingUrl ?? null,
        notifyEmail: config.challenge.notifyEmail ?? null,
        ...(config.log ? { log: config.log.child({ component: 'challenge' }) } : {}),
      })
    : null;

  // The ERP connection in use is synced on a schedule (single-flight; another process holding the
  // sync is simply skipped). Before a check, records older than the limit are synced first.
  const erpSyncTimer =
    erpApi && config.erpApi?.syncMinutes !== 0
      ? setInterval(
          () => {
            if (erpApi.isActive()) void erpApi.sync('scheduled', null).catch(() => undefined);
          },
          (config.erpApi?.syncMinutes ?? 30) * 60_000,
        ).unref()
      : null;

  const cookieSecure = config.auth?.cookieSecure ?? environment !== 'development';
  const server = await buildServer({
    erpApi: erpApi ? { api: erpApi, sampleErp: sampleOn } : null,
    verify,
    sheets: {
      reader: config.sheets?.reader ?? null,
      refreshMinutes: config.sheets?.refreshMinutes ?? 15,
    },
    veyra,
    aiReader,
    cloudOcr: cloudOcr
      ? {
          provider: textractProvider(cloudOcr.region),
          region: cloudOcr.region,
          test: () => cloudOcr.test(),
        }
      : null,
    environment,
    commercial,
    challenge,
    ...(demoMode ? { resetDemo, demoBusiness } : {}),
    ...(config.log ? { log: config.log } : {}),
    ...(config.limits ? { limits: config.limits } : {}),
    ...(config.rateLimits ? { rateLimits: config.rateLimits } : {}),
    ...(config.trustProxy !== undefined ? { trustProxy: config.trustProxy } : {}),
    web: config.web ?? null,
    release: config.release ?? null,
    auth: {
      sessions,
      users,
      cookieSecure,
      // The demo sign-in exists only in demo mode, never in production.
      demoPin: demoMode ? (config.auth?.demoPin ?? null) : null,
      publicOrigins: config.auth?.publicOrigins ?? DEV_ORIGINS,
      corsOrigins: config.auth?.corsOrigins ?? [],
    },
    readiness: readinessCheck({
      veyra,
      storage,
      runner,
      pingDatabase: database.ping,
      poolStats: database.poolStats,
      environment,
      expectWorker: true,
    }),
  });
  let closed: Promise<void> | null = null;
  return {
    veyra,
    runner,
    server,
    storage,
    erpApi,
    sessions,
    users,
    commercial,
    challenge,
    aiReader,
    /** The session cookie's name (it depends on whether it is Secure). */
    cookieName: sessionCookieName(cookieSecure),
    environment,
    database,
    /**
     * Loads the PDF reader and starts the OCR engine now (Phase 7), so the first invoice after a
     * start is not slower than the rest. The server calls it before taking traffic; tests do not.
     */
    warmUp: warmUpExtractor,
    /**
     * Graceful shutdown: stop taking requests (in-flight ones finish), let the current job finish
     * or put it back in the queue, then close the database, the ERP and the document readers.
     */
    close: (graceMs = config.jobs?.shutdownGraceMs ?? 25_000) =>
      (closed ??= (async () => {
        if (erpSyncTimer) clearInterval(erpSyncTimer);
        await server.close();
        await challenge?.shutdown(graceMs);
        await runner.shutdown(graceMs);
        await database.close();
        erp.close();
        await extractor.close?.();
      })()),
  };
}
