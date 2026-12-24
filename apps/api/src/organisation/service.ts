import { and, asc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { isGstStateCode, isValidPan, validateGstin } from '@veyra/india-tax';
import {
  LOCATION_TYPES,
  type AccessScope,
  type ApiLegalEntity,
  type ApiLocation,
  type ApiOrganisation,
  type LocationType,
} from '@veyra/shared';
import type { SecurityContext, Users } from '../auth/users';
import type { VeyraDb } from '../db/open';
import * as t from '../db/schema';
import { ulid } from '../ids';
import { VeyraError } from '../workflow/veyra';

/**
 * The organization's structure and who may reach which part of it (docs/ORGANISATION.md).
 *
 * - A legal entity is an accounting and tax identity; a location is an operational site of one
 *   legal entity (outlet, warehouse, factory, office, other).
 * - A user's role says what they may do; their scope says where. `organization` reaches
 *   everything; `assigned` reaches only the legal entities (with all their locations) and the
 *   locations assigned to them. Nothing assigned reaches nothing.
 *
 * Every query here is bound to this deployment's organization: an id sent by a client is only
 * ever looked up within it, so another organization's row is "not found", never reachable. The
 * database refuses cross-organization links too (composite foreign keys, migration 0014).
 */

/** Where a signed-in user may work, resolved on the server for every request. */
export type Scope =
  | { kind: 'organization' }
  | {
      kind: 'assigned';
      /** Legal entities assigned whole. */
      legalEntityIds: readonly string[];
      /** Locations reachable: assigned one by one, or through an assigned legal entity. */
      locationIds: readonly string[];
    };

export const ORGANIZATION_SCOPE: Scope = { kind: 'organization' };

type EntityRow = typeof t.legalEntities.$inferSelect;
type LocationRow = typeof t.locations.$inferSelect;

const entityDto = (e: EntityRow): ApiLegalEntity => ({
  id: e.id,
  name: e.name,
  legalName: e.legalName,
  pan: e.pan,
  gstin: e.gstin,
  cin: e.cin,
  stateCode: e.stateCode,
  registeredAddress: e.registeredAddress,
  active: e.active,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
});

const locationDto = (l: LocationRow): ApiLocation => ({
  id: l.id,
  legalEntityId: l.legalEntityId,
  name: l.name,
  code: l.code,
  type: l.type as LocationType,
  gstin: l.gstin,
  stateCode: l.stateCode,
  address: l.address,
  erpCode: l.erpCode,
  active: l.active,
  createdAt: l.createdAt,
  updatedAt: l.updatedAt,
});

export interface EntityInput {
  name: string;
  legalName: string;
  pan?: string | null | undefined;
  gstin?: string | null | undefined;
  cin?: string | null | undefined;
  stateCode?: string | null | undefined;
  registeredAddress?: string | null | undefined;
  active?: boolean | undefined;
}

export interface LocationInput {
  legalEntityId: string;
  name: string;
  code?: string | null | undefined;
  type: LocationType;
  gstin?: string | null | undefined;
  stateCode?: string | null | undefined;
  address?: string | null | undefined;
  erpCode?: string | null | undefined;
  active?: boolean | undefined;
}

/** What a location manager may change on their own sites; the rest is the administrator's. */
const MANAGER_FIELDS = new Set(['name', 'address']);

const text = (v: string | null | undefined, max: number, label: string): string | null => {
  const s = v?.replace(/\s+/g, ' ').trim() ?? '';
  if (!s) return null;
  if (s.length > max) throw new VeyraError('INVALID_INPUT', `${label} is too long.`);
  return s;
};
const required = (v: string | null | undefined, max: number, label: string): string => {
  const s = text(v, max, label);
  if (!s) throw new VeyraError('INVALID_INPUT', `Enter the ${label.toLowerCase()}.`);
  return s;
};

export class Organisation {
  constructor(
    readonly db: VeyraDb,
    readonly organizationId: string,
    readonly users: Users,
    readonly clock: () => Date = () => new Date(),
  ) {}

  private now = () => this.clock().toISOString();

  // ── Scope ───────────────────────────────────────────────────────────────

  /**
   * A user's scope, from the database (never from the request). An `assigned` user reaches the
   * locations assigned to them and every location of a legal entity assigned to them; inactive
   * entities and locations are still reached, so their history stays visible to their people.
   */
  async scopeOf(user: { id: string; accessScope: AccessScope | string }): Promise<Scope> {
    if (user.accessScope !== 'assigned') return ORGANIZATION_SCOPE;
    const rows = await this.db
      .select({ entity: t.userAccess.legalEntityId, location: t.userAccess.locationId })
      .from(t.userAccess)
      .where(
        and(eq(t.userAccess.organizationId, this.organizationId), eq(t.userAccess.userId, user.id)),
      );
    const legalEntityIds = rows.map((r) => r.entity).filter((x): x is string => x !== null);
    const direct = rows.map((r) => r.location).filter((x): x is string => x !== null);
    const viaEntity = legalEntityIds.length
      ? (
          await this.db
            .select({ id: t.locations.id })
            .from(t.locations)
            .where(
              and(
                eq(t.locations.organizationId, this.organizationId),
                inArray(t.locations.legalEntityId, legalEntityIds),
              ),
            )
        ).map((r) => r.id)
      : [];
    return {
      kind: 'assigned',
      legalEntityIds,
      locationIds: [...new Set([...direct, ...viaEntity])],
    };
  }

  /**
   * The invoices a scope reaches, as a condition on `invoices`. Organization: all. Assigned: an
   * invoice of a reachable location, or of an assigned legal entity. An invoice with neither (not
   * yet placed) is reached only organization-wide.
   */
  static invoiceCondition(scope: Scope): SQL | undefined {
    if (scope.kind === 'organization') return undefined;
    const parts: SQL[] = [];
    if (scope.locationIds.length)
      parts.push(inArray(t.invoices.locationId, [...scope.locationIds]));
    if (scope.legalEntityIds.length)
      parts.push(inArray(t.invoices.legalEntityId, [...scope.legalEntityIds]));
    return parts.length ? or(...parts) : sql`false`;
  }

  /** Whether one invoice is in the scope. A missing invoice is not. */
  async invoiceVisible(scope: Scope, invoiceId: string): Promise<boolean> {
    const condition = Organisation.invoiceCondition(scope);
    const row = (
      await this.db
        .select({ id: t.invoices.id })
        .from(t.invoices)
        .where(
          condition ? and(eq(t.invoices.id, invoiceId), condition) : eq(t.invoices.id, invoiceId),
        )
        .limit(1)
    )[0];
    return row !== undefined;
  }

  /** The invoice ids a scope reaches (for lists); null: all. */
  async visibleInvoiceIds(scope: Scope): Promise<Set<string> | null> {
    const condition = Organisation.invoiceCondition(scope);
    if (!condition) return null;
    const rows = await this.db.select({ id: t.invoices.id }).from(t.invoices).where(condition);
    return new Set(rows.map((r) => r.id));
  }

  private reachesLocation(scope: Scope, location: LocationRow): boolean {
    return (
      scope.kind === 'organization' ||
      scope.locationIds.includes(location.id) ||
      scope.legalEntityIds.includes(location.legalEntityId)
    );
  }

  // ── The structure, as the user may see it ───────────────────────────────

  async view(scope: Scope): Promise<ApiOrganisation> {
    const org = (
      await this.db
        .select()
        .from(t.organizations)
        .where(eq(t.organizations.id, this.organizationId))
        .limit(1)
    )[0];
    if (!org) throw new VeyraError('NOT_FOUND', 'Organization not found.');
    const [entities, locations] = await Promise.all([
      this.db
        .select()
        .from(t.legalEntities)
        .where(eq(t.legalEntities.organizationId, this.organizationId))
        .orderBy(asc(t.legalEntities.name), asc(t.legalEntities.seq)),
      this.db
        .select()
        .from(t.locations)
        .where(eq(t.locations.organizationId, this.organizationId))
        .orderBy(asc(t.locations.name), asc(t.locations.seq)),
    ]);
    const shownLocations = locations.filter((l) => this.reachesLocation(scope, l));
    // An assigned user sees the legal entities of their locations too (for context), never others.
    const entityIds = new Set(
      scope.kind === 'organization'
        ? entities.map((e) => e.id)
        : [...scope.legalEntityIds, ...shownLocations.map((l) => l.legalEntityId)],
    );
    return {
      id: org.id,
      name: org.name,
      scope: scope.kind,
      legalEntities: entities.filter((e) => entityIds.has(e.id)).map(entityDto),
      locations: shownLocations.map(locationDto),
    };
  }

  // ── Legal entities ──────────────────────────────────────────────────────

  private async entity(id: string): Promise<EntityRow> {
    const row = (
      await this.db
        .select()
        .from(t.legalEntities)
        .where(
          and(eq(t.legalEntities.id, id), eq(t.legalEntities.organizationId, this.organizationId)),
        )
        .limit(1)
    )[0];
    if (!row) throw new VeyraError('NOT_FOUND', 'Legal entity not found.');
    return row;
  }

  /** PAN, GSTIN and state, checked together: a GSTIN's PAN is the entity's PAN. */
  private identity(input: {
    pan?: string | null | undefined;
    gstin?: string | null | undefined;
    stateCode?: string | null | undefined;
  }) {
    const pan = text(input.pan, 10, 'PAN')?.toUpperCase() ?? null;
    if (pan && !isValidPan(pan))
      throw new VeyraError('INVALID_INPUT', 'Enter a valid PAN (for example AAACS1234A).', {
        field: 'pan',
      });
    const gstinText = text(input.gstin, 15, 'GSTIN')?.toUpperCase() ?? null;
    let gstin: string | null = null;
    let gstState: string | null = null;
    if (gstinText) {
      const parsed = validateGstin(gstinText);
      if (!parsed.ok)
        throw new VeyraError('INVALID_INPUT', 'Enter a valid GSTIN.', { field: 'gstin' });
      gstin = parsed.value.gstin;
      gstState = parsed.value.stateCode;
      if (pan && parsed.value.pan !== pan)
        throw new VeyraError('INVALID_INPUT', 'The GSTIN belongs to a different PAN.', {
          field: 'gstin',
        });
    }
    const state = text(input.stateCode, 2, 'State code');
    if (state && !isGstStateCode(state))
      throw new VeyraError('INVALID_INPUT', 'Choose a valid GST state code.', {
        field: 'stateCode',
      });
    if (state && gstState && state !== gstState)
      throw new VeyraError('INVALID_INPUT', 'The state does not match the GSTIN.', {
        field: 'stateCode',
      });
    return { pan, gstin, stateCode: state ?? gstState };
  }

  private async uniqueEntityGstin(gstin: string | null, exceptId: string | null): Promise<void> {
    if (!gstin) return;
    const clash = (
      await this.db
        .select({ id: t.legalEntities.id })
        .from(t.legalEntities)
        .where(
          and(
            eq(t.legalEntities.organizationId, this.organizationId),
            eq(t.legalEntities.gstin, gstin),
          ),
        )
        .limit(1)
    )[0];
    if (clash && clash.id !== exceptId)
      throw new VeyraError('CONFLICT', 'Another legal entity already has this GSTIN.', {
        field: 'gstin',
      });
  }

  async createEntity(input: EntityInput, ctx: SecurityContext): Promise<ApiLegalEntity> {
    const id = this.identity(input);
    await this.uniqueEntityGstin(id.gstin, null);
    const now = this.now();
    const [row] = await this.db
      .insert(t.legalEntities)
      .values({
        id: ulid(),
        organizationId: this.organizationId,
        name: required(input.name, 120, 'Name'),
        legalName: required(input.legalName, 200, 'Legal name'),
        pan: id.pan ?? (id.gstin ? id.gstin.slice(2, 12) : null),
        gstin: id.gstin,
        cin: text(input.cin, 21, 'CIN')?.toUpperCase() ?? null,
        stateCode: id.stateCode,
        registeredAddress: text(input.registeredAddress, 500, 'Registered address'),
        active: input.active ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!row) throw new Error('The legal entity was not recorded.');
    await this.users.record('legal_entity.created', ctx, { legalEntityId: row.id });
    return entityDto(row);
  }

  async updateEntity(
    entityId: string,
    patch: Partial<EntityInput>,
    ctx: SecurityContext,
  ): Promise<ApiLegalEntity> {
    const current = await this.entity(entityId);
    const merged = {
      pan: patch.pan === undefined ? current.pan : patch.pan,
      gstin: patch.gstin === undefined ? current.gstin : patch.gstin,
      stateCode: patch.stateCode === undefined ? current.stateCode : patch.stateCode,
    };
    const id = this.identity(merged);
    await this.uniqueEntityGstin(id.gstin, entityId);
    // A location's own GSTIN carries the entity's PAN: changing the PAN must keep them consistent.
    if (id.pan && id.pan !== current.pan) {
      const sites = await this.db
        .select({ gstin: t.locations.gstin })
        .from(t.locations)
        .where(eq(t.locations.legalEntityId, entityId));
      if (sites.some((s) => s.gstin && s.gstin.slice(2, 12) !== id.pan))
        throw new VeyraError(
          'INVALID_INPUT',
          "This PAN does not match the GSTIN of one of this entity's locations.",
          { field: 'pan' },
        );
    }
    const [row] = await this.db
      .update(t.legalEntities)
      .set({
        name: patch.name === undefined ? current.name : required(patch.name, 120, 'Name'),
        legalName:
          patch.legalName === undefined
            ? current.legalName
            : required(patch.legalName, 200, 'Legal name'),
        pan: id.pan,
        gstin: id.gstin,
        cin:
          patch.cin === undefined
            ? current.cin
            : (text(patch.cin, 21, 'CIN')?.toUpperCase() ?? null),
        stateCode: id.stateCode,
        registeredAddress:
          patch.registeredAddress === undefined
            ? current.registeredAddress
            : text(patch.registeredAddress, 500, 'Registered address'),
        active: patch.active ?? current.active,
        updatedAt: this.now(),
      })
      .where(
        and(
          eq(t.legalEntities.id, entityId),
          eq(t.legalEntities.organizationId, this.organizationId),
        ),
      )
      .returning();
    if (!row) throw new VeyraError('NOT_FOUND', 'Legal entity not found.');
    await this.users.record('legal_entity.updated', ctx, { legalEntityId: row.id });
    return entityDto(row);
  }

  // ── Locations ───────────────────────────────────────────────────────────

  private async location(id: string): Promise<LocationRow> {
    const row = (
      await this.db
        .select()
        .from(t.locations)
        .where(and(eq(t.locations.id, id), eq(t.locations.organizationId, this.organizationId)))
        .limit(1)
    )[0];
    if (!row) throw new VeyraError('NOT_FOUND', 'Location not found.');
    return row;
  }

  /** A site's own GSTIN must be a valid registration of its legal entity (same PAN). */
  private async siteIdentity(
    entity: EntityRow,
    input: { gstin?: string | null | undefined; stateCode?: string | null | undefined },
  ): Promise<{ gstin: string | null; stateCode: string | null }> {
    const id = this.identity({ gstin: input.gstin, stateCode: input.stateCode });
    if (id.gstin) {
      const pan = entity.pan ?? entity.gstin?.slice(2, 12) ?? null;
      if (pan && id.gstin.slice(2, 12) !== pan)
        throw new VeyraError(
          'INVALID_INPUT',
          "This GSTIN is not one of the legal entity's registrations (its PAN differs).",
          { field: 'gstin' },
        );
    }
    return { gstin: id.gstin, stateCode: id.stateCode };
  }

  private async uniqueCodes(
    code: string | null,
    erpCode: string | null,
    exceptId: string | null,
  ): Promise<void> {
    for (const [column, value, label] of [
      [t.locations.code, code, 'code'],
      [t.locations.erpCode, erpCode, 'ERP code'],
    ] as const) {
      if (!value) continue;
      const clash = (
        await this.db
          .select({ id: t.locations.id })
          .from(t.locations)
          .where(and(eq(t.locations.organizationId, this.organizationId), eq(column, value)))
          .limit(1)
      )[0];
      if (clash && clash.id !== exceptId)
        throw new VeyraError('CONFLICT', `Another location already has this ${label}.`, {
          field: label === 'code' ? 'code' : 'erpCode',
        });
    }
  }

  private static type(value: string): LocationType {
    if (!(LOCATION_TYPES as readonly string[]).includes(value))
      throw new VeyraError('INVALID_INPUT', 'Choose a location type.', { field: 'type' });
    return value as LocationType;
  }

  async createLocation(input: LocationInput, ctx: SecurityContext): Promise<ApiLocation> {
    const entity = await this.entity(input.legalEntityId);
    const site = await this.siteIdentity(entity, input);
    const code = text(input.code, 40, 'Code')?.toUpperCase() ?? null;
    const erpCode = text(input.erpCode, 80, 'ERP code');
    await this.uniqueCodes(code, erpCode, null);
    const now = this.now();
    const [row] = await this.db
      .insert(t.locations)
      .values({
        id: ulid(),
        organizationId: this.organizationId,
        legalEntityId: entity.id,
        name: required(input.name, 120, 'Name'),
        code,
        type: Organisation.type(input.type),
        gstin: site.gstin,
        stateCode: site.stateCode,
        address: text(input.address, 500, 'Address'),
        erpCode,
        active: input.active ?? true,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!row) throw new Error('The location was not recorded.');
    await this.users.record('location.created', ctx, {
      locationId: row.id,
      legalEntityId: entity.id,
    });
    return locationDto(row);
  }

  /**
   * Changes a location. An organization-wide administrator may change anything (including moving
   * the site to another legal entity of the organization); a location manager only the name and
   * address of a location in their scope.
   */
  async updateLocation(
    locationId: string,
    patch: Partial<LocationInput>,
    ctx: SecurityContext,
    by: { scope: Scope; full: boolean },
  ): Promise<ApiLocation> {
    const current = await this.location(locationId);
    if (!this.reachesLocation(by.scope, current))
      throw new VeyraError('NOT_FOUND', 'Location not found.');
    if (!by.full) {
      const other = Object.entries(patch).find(
        ([k, v]) => v !== undefined && !MANAGER_FIELDS.has(k),
      );
      if (other)
        throw new VeyraError(
          'FORBIDDEN',
          'Only an administrator can change this. You can change the name and address.',
        );
    }
    const entity = await this.entity(patch.legalEntityId ?? current.legalEntityId);
    const site = await this.siteIdentity(entity, {
      gstin: patch.gstin === undefined ? current.gstin : patch.gstin,
      stateCode: patch.stateCode === undefined ? current.stateCode : patch.stateCode,
    });
    const code =
      patch.code === undefined
        ? current.code
        : (text(patch.code, 40, 'Code')?.toUpperCase() ?? null);
    const erpCode =
      patch.erpCode === undefined ? current.erpCode : text(patch.erpCode, 80, 'ERP code');
    await this.uniqueCodes(code, erpCode, locationId);
    const [row] = await this.db
      .update(t.locations)
      .set({
        legalEntityId: entity.id,
        name: patch.name === undefined ? current.name : required(patch.name, 120, 'Name'),
        code,
        type: patch.type === undefined ? current.type : Organisation.type(patch.type),
        gstin: site.gstin,
        stateCode: site.stateCode,
        address:
          patch.address === undefined ? current.address : text(patch.address, 500, 'Address'),
        erpCode,
        active: patch.active ?? current.active,
        updatedAt: this.now(),
      })
      .where(
        and(eq(t.locations.id, locationId), eq(t.locations.organizationId, this.organizationId)),
      )
      .returning();
    if (!row) throw new VeyraError('NOT_FOUND', 'Location not found.');
    await this.users.record('location.updated', ctx, { locationId: row.id });
    return locationDto(row);
  }

  // ── User access ─────────────────────────────────────────────────────────

  async accessOf(userId: string): Promise<{
    accessScope: AccessScope;
    legalEntityIds: string[];
    locationIds: string[];
  }> {
    const user = await this.users.get(userId);
    const rows = await this.db
      .select({ entity: t.userAccess.legalEntityId, location: t.userAccess.locationId })
      .from(t.userAccess)
      .where(
        and(eq(t.userAccess.organizationId, this.organizationId), eq(t.userAccess.userId, userId)),
      )
      .orderBy(asc(t.userAccess.seq));
    return {
      accessScope: user.accessScope as AccessScope,
      legalEntityIds: rows.map((r) => r.entity).filter((x): x is string => x !== null),
      locationIds: rows.map((r) => r.location).filter((x): x is string => x !== null),
    };
  }

  /** Every user's assignments at once (the team list). */
  async allAccess(): Promise<Map<string, { legalEntityIds: string[]; locationIds: string[] }>> {
    const rows = await this.db
      .select()
      .from(t.userAccess)
      .where(eq(t.userAccess.organizationId, this.organizationId))
      .orderBy(asc(t.userAccess.seq));
    const out = new Map<string, { legalEntityIds: string[]; locationIds: string[] }>();
    for (const r of rows) {
      const a = out.get(r.userId) ?? { legalEntityIds: [], locationIds: [] };
      if (r.legalEntityId) a.legalEntityIds.push(r.legalEntityId);
      if (r.locationId) a.locationIds.push(r.locationId);
      out.set(r.userId, a);
    }
    return out;
  }

  /**
   * Sets a user's scope and assignments in one step (replacing the earlier ones). Every id must be
   * one of this organization's; administrators keep organization-wide access. The user's open
   * sessions see the change on their next request (the scope is read per request).
   */
  async setAccess(
    userId: string,
    input: { accessScope: AccessScope; legalEntityIds: string[]; locationIds: string[] },
    ctx: SecurityContext,
  ) {
    const user = await this.users.get(userId);
    if (input.accessScope === 'assigned' && (user.role === 'ADMIN' || user.role === 'VEYRA_ADMIN'))
      throw new VeyraError(
        'INVALID_INPUT',
        'An administrator always has access to the whole organization.',
      );
    const entityIds = [...new Set(input.legalEntityIds)];
    const locationIds = [...new Set(input.locationIds)];
    if (entityIds.length + locationIds.length > 500)
      throw new VeyraError('INVALID_INPUT', 'Too many assignments.');
    if (input.accessScope === 'organization' && (entityIds.length || locationIds.length))
      throw new VeyraError(
        'INVALID_INPUT',
        'Organization-wide access covers every entity and location: leave the assignments empty.',
      );
    // Only this organization's ids: anything else is refused as if it did not exist.
    if (entityIds.length) {
      const found = await this.db
        .select({ id: t.legalEntities.id })
        .from(t.legalEntities)
        .where(
          and(
            eq(t.legalEntities.organizationId, this.organizationId),
            inArray(t.legalEntities.id, entityIds),
          ),
        );
      if (found.length !== entityIds.length)
        throw new VeyraError('NOT_FOUND', 'Legal entity not found.');
    }
    if (locationIds.length) {
      const found = await this.db
        .select({ id: t.locations.id })
        .from(t.locations)
        .where(
          and(
            eq(t.locations.organizationId, this.organizationId),
            inArray(t.locations.id, locationIds),
          ),
        );
      if (found.length !== locationIds.length)
        throw new VeyraError('NOT_FOUND', 'Location not found.');
    }
    const now = this.now();
    await this.db.transaction(async (tx) => {
      await tx
        .update(t.users)
        .set({ accessScope: input.accessScope, updatedAt: now })
        .where(and(eq(t.users.id, userId), eq(t.users.organizationId, this.organizationId)));
      await tx
        .delete(t.userAccess)
        .where(
          and(
            eq(t.userAccess.organizationId, this.organizationId),
            eq(t.userAccess.userId, userId),
          ),
        );
      const rows = [
        ...entityIds.map((legalEntityId) => ({ legalEntityId, locationId: null })),
        ...locationIds.map((locationId) => ({ legalEntityId: null, locationId })),
      ].map((r) => ({
        id: ulid(),
        organizationId: this.organizationId,
        userId,
        ...r,
        grantedByUserId: ctx.userId,
        createdAt: now,
      }));
      if (rows.length) await tx.insert(t.userAccess).values(rows);
    });
    await this.users.record(
      'user.access_changed',
      ctx,
      {
        scope: input.accessScope,
        legalEntities: entityIds.length,
        locations: locationIds.length,
      },
      userId,
    );
    return this.accessOf(userId);
  }

  // ── Where a new invoice belongs ─────────────────────────────────────────

  /**
   * The legal entity and location of an invoice being uploaded, checked against the uploader's
   * scope. An organization-wide user may leave it unplaced (as before locations existed); an
   * assigned user must place it in one of their locations (or entities), so they can still see it.
   */
  async placeUpload(
    scope: Scope,
    input: { locationId?: string | null; legalEntityId?: string | null },
  ): Promise<{ legalEntityId: string | null; locationId: string | null }> {
    if (input.locationId) {
      const location = await this.location(input.locationId).catch(() => null);
      if (!location || !this.reachesLocation(scope, location))
        throw new VeyraError('NOT_FOUND', 'Location not found.');
      const entity = await this.entity(location.legalEntityId);
      if (!location.active || !entity.active)
        throw new VeyraError('INVALID_INPUT', 'This location is not active.');
      if (input.legalEntityId && input.legalEntityId !== location.legalEntityId)
        throw new VeyraError('INVALID_INPUT', 'This location belongs to another legal entity.');
      return { legalEntityId: location.legalEntityId, locationId: location.id };
    }
    if (input.legalEntityId) {
      const entity = await this.entity(input.legalEntityId).catch(() => null);
      const reaches =
        scope.kind === 'organization' ||
        (entity !== null && scope.legalEntityIds.includes(entity.id));
      if (!entity || !reaches) throw new VeyraError('NOT_FOUND', 'Legal entity not found.');
      if (!entity.active) throw new VeyraError('INVALID_INPUT', 'This legal entity is not active.');
      return { legalEntityId: entity.id, locationId: null };
    }
    if (scope.kind === 'assigned')
      throw new VeyraError('INVALID_INPUT', 'Choose the location this invoice is for.', {
        field: 'locationId',
      });
    return { legalEntityId: null, locationId: null };
  }
}
