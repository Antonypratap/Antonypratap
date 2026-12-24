import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ApiInbox,
  ApiLegalEntity,
  ApiLocation,
  ApiOrganisation,
  ApiUser,
} from '@veyra/shared';
import * as t from '../db/schema';
import { ulid } from '../ids';
import { createTestApp } from '../test/app';
import { testSession, type TestSession } from '../test/auth';
import { DEMO_NOW } from '../test/harness';

/**
 * Phase 1 of multi-entity, multi-location (docs/ORGANISATION.md): legal entities, locations, who
 * may reach them, and invoices seen only where a user may work. Real PostgreSQL; every company,
 * GSTIN and document here is made up.
 */
type App = Awaited<ReturnType<typeof createTestApp>>;
let app: App;
let dir = '';
const DOCS = new URL('../../../../fixtures/documents/', import.meta.url);
const pdf = (name: string) => new Uint8Array(readFileSync(new URL(name, DOCS)));

// Made-up identities with valid checksums: two PANs, each with registrations in two states.
const PAN_A = 'AAFCS5678K';
const GSTIN_A_KA = '29AAFCS5678K1ZK';
const PAN_B = 'AAACS1111A';
const GSTIN_B_KA = '29AAACS1111A1Z6';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';
const call = (s: TestSession, method: Method, url: string, payload?: unknown) =>
  app.anonymous({
    method,
    url: `/api/v1${url}`,
    headers: s.headers,
    ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
  });

/** An invoice upload, with its location (or entity) as form fields before the file. */
function upload(s: TestSession, file: string, fields: Record<string, string> = {}) {
  const boundary = '----veyra-org';
  const parts = Object.entries(fields).map(
    ([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
  );
  return app.anonymous({
    method: 'POST',
    url: '/api/v1/documents',
    headers: { ...s.headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(parts.join('')),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file}"\r\nContent-Type: application/pdf\r\n\r\n`,
      ),
      Buffer.from(pdf(file)),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
}

let admin: TestSession;
let entityA: ApiLegalEntity;
let entityB: ApiLegalEntity;
let outletA: ApiLocation;
let warehouseA: ApiLocation;
let factoryA: ApiLocation;
let outletB: ApiLocation;

/** A customer user with a role and access, signed in. */
async function person(
  role: 'FINANCE' | 'PROCUREMENT' | 'LOCATION_MANAGER' | 'REVIEWER',
  access: {
    accessScope: 'organization' | 'assigned';
    legalEntityIds?: string[];
    locationIds?: string[];
  },
): Promise<TestSession> {
  const s = await testSession(app, { role });
  const res = await call(admin, 'PUT', `/users/${s.userId}/access`, {
    legalEntityIds: [],
    locationIds: [],
    ...access,
  });
  expect(res.statusCode, res.body).toBe(200);
  return s;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'veyra-org-'));
  app = await createTestApp({
    dataDir: dir,
    demo: true,
    allowFixtureExtractor: true,
    nodeEnv: 'test',
    clock: () => new Date(DEMO_NOW),
  });
  app.runner.stop();
  admin = await testSession(app, { role: 'ADMIN' });
});
afterAll(async () => {
  await app.close(0);
  rmSync(dir, { recursive: true, force: true });
});

describe('legal entities and locations', () => {
  it('an administrator creates several legal entities, each with its own tax identity', async () => {
    const a = await call(admin, 'POST', '/organisation/legal-entities', {
      name: 'Shakti Steel',
      legalName: 'Shakti Steel Suppliers Private Limited',
      gstin: GSTIN_A_KA,
      registeredAddress: 'Plot 14, Peenya, Bengaluru',
    });
    expect(a.statusCode, a.body).toBe(201);
    entityA = a.json<ApiLegalEntity>();
    // PAN and state come from the GSTIN when not given.
    expect(entityA).toMatchObject({ pan: PAN_A, gstin: GSTIN_A_KA, stateCode: '29', active: true });

    const b = await call(admin, 'POST', '/organisation/legal-entities', {
      name: 'Veyra Demo Industries',
      legalName: 'Veyra Demo Industries Private Limited',
      pan: PAN_B,
    });
    expect(b.statusCode, b.body).toBe(201);
    entityB = b.json<ApiLegalEntity>();
    // Not every entity has a GSTIN recorded at the top: its sites may hold the registrations.
    expect(entityB).toMatchObject({ pan: PAN_B, gstin: null });
  });

  it('refuses an invalid GSTIN, a GSTIN of another PAN, and a GSTIN already used', async () => {
    const bad = await call(admin, 'POST', '/organisation/legal-entities', {
      name: 'X',
      legalName: 'X Ltd',
      gstin: '29AAFCS5678K1ZZ',
    });
    expect([bad.statusCode, bad.json<{ error: { code: string } }>().error.code]).toEqual([
      422,
      'INVALID_INPUT',
    ]);
    const otherPan = await call(admin, 'POST', '/organisation/legal-entities', {
      name: 'X',
      legalName: 'X Ltd',
      pan: PAN_B,
      gstin: GSTIN_A_KA,
    });
    expect(otherPan.statusCode).toBe(422);
    const twice = await call(admin, 'POST', '/organisation/legal-entities', {
      name: 'Again',
      legalName: 'Again Ltd',
      gstin: GSTIN_A_KA,
    });
    expect(twice.statusCode).toBe(409);
  });

  it('several locations per legal entity, of different types; a site may hold its own GSTIN', async () => {
    const make = async (body: Record<string, unknown>) => {
      const res = await call(admin, 'POST', '/organisation/locations', body);
      expect(res.statusCode, res.body).toBe(201);
      return res.json<ApiLocation>();
    };
    outletA = await make({
      legalEntityId: entityA.id,
      name: 'Indiranagar outlet',
      type: 'outlet',
      code: 'blr-01',
    });
    warehouseA = await make({
      legalEntityId: entityA.id,
      name: 'Hoskote warehouse',
      type: 'warehouse',
      code: 'WH-1',
      erpCode: 'BRN0000001',
    });
    factoryA = await make({ legalEntityId: entityA.id, name: 'Peenya works', type: 'factory' });
    outletB = await make({
      legalEntityId: entityB.id,
      name: 'Koramangala outlet',
      type: 'outlet',
      gstin: GSTIN_B_KA,
    });
    expect(outletA).toMatchObject({ legalEntityId: entityA.id, code: 'BLR-01', type: 'outlet' });
    // A warehouse is a location of its legal entity, not a legal entity of its own.
    expect(warehouseA).toMatchObject({ legalEntityId: entityA.id, type: 'warehouse' });
    expect(outletB).toMatchObject({ gstin: GSTIN_B_KA, stateCode: '29' });

    const view = (await call(admin, 'GET', '/organisation')).json<ApiOrganisation>();
    expect(view.scope).toBe('organization');
    expect(view.legalEntities.map((e) => e.id).sort()).toEqual([entityA.id, entityB.id].sort());
    expect(view.locations).toHaveLength(4);
  });

  it('refuses a site GSTIN of another PAN, a duplicate code, and an unknown type', async () => {
    const otherPan = await call(admin, 'POST', '/organisation/locations', {
      legalEntityId: entityA.id,
      name: 'Wrong registration',
      type: 'office',
      gstin: GSTIN_B_KA,
    });
    expect(otherPan.statusCode).toBe(422);
    const sameCode = await call(admin, 'POST', '/organisation/locations', {
      legalEntityId: entityB.id,
      name: 'Clash',
      type: 'office',
      code: 'BLR-01',
    });
    expect(sameCode.statusCode).toBe(409);
    const badType = await call(admin, 'POST', '/organisation/locations', {
      legalEntityId: entityB.id,
      name: 'Shed',
      type: 'shed',
    });
    expect(badType.statusCode).toBe(422);
  });

  it('a location can move to another legal entity of the organization (administrator only)', async () => {
    const moved = await call(admin, 'PATCH', `/organisation/locations/${factoryA.id}`, {
      legalEntityId: entityB.id,
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json<ApiLocation>().legalEntityId).toBe(entityB.id);
    const back = await call(admin, 'PATCH', `/organisation/locations/${factoryA.id}`, {
      legalEntityId: entityA.id,
    });
    expect(back.json<ApiLocation>().legalEntityId).toBe(entityA.id);
  });
});

describe('who sees which invoices', () => {
  const invoices: Record<string, string> = {};
  let centralFinance: TestSession;
  let outletManager: TestSession;
  let warehouseReviewer: TestSession;
  let multiSite: TestSession;
  let entityFinance: TestSession;
  let unassigned: TestSession;

  const inboxIds = async (s: TestSession) =>
    (await call(s, 'GET', '/invoices'))
      .json<ApiInbox>()
      .invoices.map((i) => i.id)
      .sort();

  beforeAll(async () => {
    centralFinance = await person('FINANCE', { accessScope: 'organization' });
    outletManager = await person('LOCATION_MANAGER', {
      accessScope: 'assigned',
      locationIds: [outletA.id],
    });
    warehouseReviewer = await person('REVIEWER', {
      accessScope: 'assigned',
      locationIds: [warehouseA.id],
    });
    multiSite = await person('PROCUREMENT', {
      accessScope: 'assigned',
      locationIds: [outletA.id, outletB.id],
    });
    entityFinance = await person('FINANCE', {
      accessScope: 'assigned',
      legalEntityIds: [entityB.id],
    });
    unassigned = await person('REVIEWER', { accessScope: 'assigned' });

    for (const [key, file, fields] of [
      ['outletA', 'D01-clean-text.pdf', { locationId: outletA.id }],
      ['warehouseA', 'D07-quantity-mismatch.pdf', { locationId: warehouseA.id }],
      ['outletB', 'D08-rate-mismatch.pdf', { locationId: outletB.id }],
      ['entityB', 'D09-ambiguous-vendor.pdf', { legalEntityId: entityB.id }],
      ['unplaced', 'D10-multi-page.pdf', {}],
    ] as const) {
      const res = await upload(centralFinance, file, fields);
      expect(res.statusCode, res.body).toBe(201);
      invoices[key] = res.json<{ invoiceId: string }>().invoiceId;
    }
  });

  it('records the legal entity with the location on every placed invoice', async () => {
    const rows = await app.veyra.db.select().from(t.invoices);
    const of = (id: string) => rows.find((r) => r.id === id);
    expect(of(invoices.outletA ?? '')).toMatchObject({
      locationId: outletA.id,
      legalEntityId: entityA.id,
    });
    expect(of(invoices.entityB ?? '')).toMatchObject({
      locationId: null,
      legalEntityId: entityB.id,
    });
    expect(of(invoices.unplaced ?? '')).toMatchObject({ locationId: null, legalEntityId: null });
  });

  it('central finance (organization-wide) sees every invoice, placed or not', async () => {
    expect(await inboxIds(centralFinance)).toEqual(Object.values(invoices).sort());
  });

  it('an outlet manager sees only their outlet', async () => {
    expect(await inboxIds(outletManager)).toEqual([invoices.outletA]);
  });

  it('a warehouse user sees only their warehouse', async () => {
    expect(await inboxIds(warehouseReviewer)).toEqual([invoices.warehouseA]);
  });

  it('a user of several locations sees each of them, and nothing else', async () => {
    expect(await inboxIds(multiSite)).toEqual([invoices.outletA, invoices.outletB].sort());
  });

  it('an entity assignment covers its locations and its entity-level invoices', async () => {
    expect(await inboxIds(entityFinance)).toEqual([invoices.outletB, invoices.entityB].sort());
  });

  it('assigned access with nothing assigned sees nothing (never everything)', async () => {
    expect(await inboxIds(unassigned)).toEqual([]);
  });

  it('another location’s invoice, document, pages, questions and audit trail are "not found"', async () => {
    const other = invoices.warehouseA ?? '';
    const doc = (
      await app.veyra.db.select().from(t.invoices).where(eq(t.invoices.id, other)).limit(1)
    )[0]?.documentId;
    for (const url of [
      `/invoices/${other}`,
      `/documents/${doc}`,
      `/documents/${doc}/file`,
      `/documents/${doc}/pages/1`,
      `/audit?invoiceId=${other}`,
    ]) {
      const res = await call(outletManager, 'GET', url);
      expect([url, res.statusCode]).toEqual([url, 404]);
    }
    for (const url of [`/invoices/${other}/reprocess`, `/invoices/${other}/recheck`])
      expect((await call(entityFinance, 'POST', url)).statusCode).toBe(404);
    const reject = await call(entityFinance, 'POST', `/invoices/${invoices.outletA}/reject`, {
      reason: 'not mine',
    });
    expect(reject.statusCode).toBe(404);
    // The invoice is still there, untouched, for those who may see it.
    expect((await call(centralFinance, 'GET', `/invoices/${other}`)).statusCode).toBe(200);
  });

  it('questions of other locations are neither listed, shown nor answerable', async () => {
    const id = ulid();
    const now = new Date(DEMO_NOW).toISOString();
    await app.veyra.db.insert(t.questions).values({
      id,
      invoiceId: invoices.warehouseA ?? '',
      kind: 'MISSING_DATA',
      code: 'MD_FIELD',
      subjectKey: 'header.totalPaise',
      prompt: 'What is the invoice total?',
      contextJson: JSON.stringify({
        summary: 'Total not read',
        evidence: '',
        facts: [],
        why: [],
        paths: [],
      }),
      optionsJson: '[]',
      inputSchemaJson: null,
      status: 'open',
      assignedToUserId: admin.userId,
      createdAt: now,
    });
    const listed = (await call(outletManager, 'GET', '/questions')).json<{ id: string }[]>();
    expect(listed.map((q) => q.id)).not.toContain(id);
    expect((await call(outletManager, 'GET', `/questions/${id}`)).statusCode).toBe(404);
    const answer = await call(outletManager, 'POST', `/questions/${id}/answer`, {
      optionId: 'reject',
    });
    expect(answer.statusCode).toBe(404);
    const mineRes = await call(warehouseReviewer, 'GET', '/questions');
    expect(mineRes.statusCode, mineRes.body).toBe(200);
    const mine = mineRes.json<{ id: string }[]>();
    expect(mine.map((q) => q.id)).toContain(id);
  });

  it('an assigned user must place an upload in one of their locations', async () => {
    const none = await upload(outletManager, 'D11-two-invoices.pdf');
    expect(none.statusCode).toBe(422);
    const elsewhere = await upload(outletManager, 'D11-two-invoices.pdf', {
      locationId: warehouseA.id,
    });
    expect(elsewhere.statusCode).toBe(404);
    const mine = await upload(outletManager, 'D11-two-invoices.pdf', { locationId: outletA.id });
    expect(mine.statusCode, mine.body).toBe(201);
    expect(await inboxIds(outletManager)).toContain(mine.json<{ invoiceId: string }>().invoiceId);
  });

  it('a duplicate upload does not reveal another location’s invoice', async () => {
    const res = await upload(outletManager, 'D07-quantity-mismatch.pdf', {
      locationId: outletA.id,
    });
    expect(res.statusCode).toBe(409);
    expect(res.body).not.toContain(invoices.warehouseA ?? 'x');
    // Someone who may see it is told which invoice it is.
    const seen = await upload(warehouseReviewer, 'D07-quantity-mismatch.pdf', {
      locationId: warehouseA.id,
    });
    expect(seen.statusCode).toBe(403); // a reviewer cannot upload at all
    const finance = await upload(centralFinance, 'D07-quantity-mismatch.pdf');
    expect(finance.body).toContain(invoices.warehouseA ?? 'x');
  });

  it('organization-wide routes refuse a user limited to some locations', async () => {
    for (const url of ['/erp/vendors', '/exports/invoices.csv', '/erp/receipt-records', '/audit']) {
      const res = await call(multiSite, 'GET', url);
      expect([url, res.statusCode]).toEqual([url, 403]);
    }
    // The same role organization-wide reaches them.
    const central = await person('PROCUREMENT', { accessScope: 'organization' });
    expect((await call(central, 'GET', '/erp/vendors')).statusCode).toBe(200);
  });

  it('the session says where the user may work; the organization view shows only that part', async () => {
    const session = (await call(outletManager, 'GET', '/auth/session')).json<{
      access: { scope: string; locationIds: string[] };
    }>();
    expect(session.access).toMatchObject({ scope: 'assigned', locationIds: [outletA.id] });
    const view = (await call(outletManager, 'GET', '/organisation')).json<ApiOrganisation>();
    expect(view.scope).toBe('assigned');
    expect(view.locations.map((l) => l.id)).toEqual([outletA.id]);
    expect(view.legalEntities.map((e) => e.id)).toEqual([entityA.id]);
    const entityView = (await call(entityFinance, 'GET', '/organisation')).json<ApiOrganisation>();
    // Entity B's sites only (the factory moved back to entity A earlier).
    expect(entityView.locations.map((l) => l.id)).toEqual([outletB.id]);
  });

  it('a location manager edits their own site’s name and address, nothing else', async () => {
    const ok = await call(outletManager, 'PATCH', `/organisation/locations/${outletA.id}`, {
      name: 'Indiranagar flagship',
      address: '100 Feet Road',
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json<ApiLocation>()).toMatchObject({ name: 'Indiranagar flagship', type: 'outlet' });
    const type = await call(outletManager, 'PATCH', `/organisation/locations/${outletA.id}`, {
      type: 'warehouse',
    });
    expect(type.statusCode).toBe(403);
    const other = await call(outletManager, 'PATCH', `/organisation/locations/${warehouseA.id}`, {
      name: 'Mine now',
    });
    expect(other.statusCode).toBe(404);
    const entity = await call(outletManager, 'POST', '/organisation/legal-entities', {
      name: 'Side business',
      legalName: 'Side Business LLP',
    });
    expect(entity.statusCode).toBe(403);
    // Nobody but an administrator assigns access.
    const grant = await call(outletManager, 'PUT', `/users/${outletManager.userId}/access`, {
      accessScope: 'organization',
    });
    expect(grant.statusCode).toBe(403);
  });

  it('access changes apply to the very next request', async () => {
    await call(admin, 'PUT', `/users/${warehouseReviewer.userId}/access`, {
      accessScope: 'assigned',
      locationIds: [outletB.id],
    });
    expect(await inboxIds(warehouseReviewer)).toEqual([invoices.outletB]);
  });
});

describe('administrators and access rules', () => {
  it('an administrator always has organization-wide access', async () => {
    const other = await testSession(app, { role: 'ADMIN' });
    const res = await call(admin, 'PUT', `/users/${other.userId}/access`, {
      accessScope: 'assigned',
      locationIds: [outletA.id],
    });
    expect(res.statusCode).toBe(422);
  });

  it('promoting an assigned user to administrator gives organization-wide access', async () => {
    const s = await person('REVIEWER', { accessScope: 'assigned', locationIds: [outletA.id] });
    const res = await call(admin, 'PATCH', `/users/${s.userId}`, { role: 'ADMIN' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<ApiUser>()).toMatchObject({
      accessScope: 'organization',
      locationIds: [],
      legalEntityIds: [],
    });
  });

  it('a new location manager starts with nothing assigned', async () => {
    const res = await call(admin, 'POST', '/users', {
      email: 'site.manager@test.invalid',
      name: 'Site Manager',
      role: 'LOCATION_MANAGER',
      password: 'a long and unusual passphrase 42',
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json<ApiUser>()).toMatchObject({ accessScope: 'assigned', locationIds: [] });
  });

  it('organization-wide access with assignments is refused as contradictory', async () => {
    const s = await testSession(app, { role: 'FINANCE' });
    const res = await call(admin, 'PUT', `/users/${s.userId}/access`, {
      accessScope: 'organization',
      locationIds: [outletA.id],
    });
    expect(res.statusCode).toBe(422);
  });
});

describe('tenant isolation', () => {
  const OTHER_ORG = '00000000000000000000000002';
  let otherEntityId = '';
  let otherLocationId = '';
  let otherUserId = '';

  beforeAll(async () => {
    const now = new Date(DEMO_NOW).toISOString();
    await app.veyra.db
      .insert(t.organizations)
      .values({ id: OTHER_ORG, name: 'Another customer', createdAt: now });
    otherEntityId = ulid();
    otherLocationId = ulid();
    otherUserId = ulid();
    await app.veyra.db.insert(t.legalEntities).values({
      id: otherEntityId,
      organizationId: OTHER_ORG,
      name: 'Other',
      legalName: 'Other Pvt Ltd',
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await app.veyra.db.insert(t.locations).values({
      id: otherLocationId,
      organizationId: OTHER_ORG,
      legalEntityId: otherEntityId,
      name: 'Other outlet',
      type: 'outlet',
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await app.veyra.db.insert(t.users).values({
      id: otherUserId,
      name: 'Other admin',
      email: 'admin@other.invalid',
      active: true,
      organizationId: OTHER_ORG,
      role: 'ADMIN',
      passwordHash: null,
      createdAt: now,
      updatedAt: now,
    });
  });

  it("another organization's user reaches none of this organization's routes", async () => {
    const intruder = await testSession(app, { userId: otherUserId });
    for (const [method, url] of [
      ['GET', '/organisation'],
      ['GET', '/invoices'],
      ['GET', '/users'],
      ['POST', '/organisation/legal-entities'],
    ] as const) {
      const res = await call(
        intruder,
        method,
        url,
        method === 'POST' ? { name: 'x', legalName: 'x' } : undefined,
      );
      expect([url, res.statusCode]).toEqual([url, 403]);
    }
  });

  it("another organization's entities and locations are never shown, changed or assignable", async () => {
    const view = (await call(admin, 'GET', '/organisation')).json<ApiOrganisation>();
    expect(view.legalEntities.map((e) => e.id)).not.toContain(otherEntityId);
    expect(view.locations.map((l) => l.id)).not.toContain(otherLocationId);
    expect(
      (
        await call(admin, 'PATCH', `/organisation/legal-entities/${otherEntityId}`, {
          name: 'Mine',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await call(admin, 'PATCH', `/organisation/locations/${otherLocationId}`, { name: 'Mine' }))
        .statusCode,
    ).toBe(404);
    expect(
      (
        await call(admin, 'POST', '/organisation/locations', {
          legalEntityId: otherEntityId,
          name: 'Planted',
          type: 'outlet',
        })
      ).statusCode,
    ).toBe(404);
    const s = await testSession(app, { role: 'REVIEWER' });
    const assign = await call(admin, 'PUT', `/users/${s.userId}/access`, {
      accessScope: 'assigned',
      locationIds: [otherLocationId],
    });
    expect(assign.statusCode).toBe(404);
    // Nor can another organization's user be given this organization's access.
    expect(
      (await call(admin, 'PUT', `/users/${otherUserId}/access`, { accessScope: 'organization' }))
        .statusCode,
    ).toBe(404);
    const upload404 = await upload(admin, 'D12-missing-receipt.pdf', {
      locationId: otherLocationId,
    });
    expect(upload404.statusCode).toBe(404);
  });

  it('the database itself refuses links that cross organizations', async () => {
    const now = new Date(DEMO_NOW).toISOString();
    // A location of this organization under another organization's legal entity.
    await expect(
      app.veyra.db.insert(t.locations).values({
        id: ulid(),
        organizationId: app.veyra.organizationId,
        legalEntityId: otherEntityId,
        name: 'Cross',
        type: 'outlet',
        active: true,
        createdAt: now,
        updatedAt: now,
      }),
    ).rejects.toThrow();
    // An assignment of this organization's user to another organization's location.
    await expect(
      app.veyra.db.insert(t.userAccess).values({
        id: ulid(),
        organizationId: app.veyra.organizationId,
        userId: admin.userId,
        locationId: otherLocationId,
        createdAt: now,
      }),
    ).rejects.toThrow();
    // An invoice placed at a location of another legal entity than the one recorded.
    await expect(
      app.veyra.db
        .update(t.invoices)
        .set({ legalEntityId: entityB.id, locationId: outletA.id })
        .where(eq(t.invoices.state, 'UPLOADED')),
    ).rejects.toThrow();
    // An administrator limited to some locations.
    await expect(
      app.veyra.db
        .update(t.users)
        .set({ accessScope: 'assigned' })
        .where(eq(t.users.id, admin.userId)),
    ).rejects.toThrow();
  });
});
