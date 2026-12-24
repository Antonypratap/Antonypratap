import { z } from 'zod';
import { LOCATION_TYPES } from '../auth';

/**
 * Wire contract for the organization's structure (docs/ORGANISATION.md): its legal entities (each
 * its own accounting and tax identity) and their operational locations (outlets, warehouses,
 * factories, offices). A user sees only the entities and locations in their access scope.
 */
export const ApiLegalEntitySchema = z.object({
  id: z.string(),
  /** The name people use (for example the brand). */
  name: z.string(),
  /** The registered legal name. */
  legalName: z.string(),
  pan: z.string().nullable(),
  /** The principal GSTIN, when the entity has one; locations may hold their own registrations. */
  gstin: z.string().nullable(),
  cin: z.string().nullable(),
  /** Two-digit GST state code of the registered office. */
  stateCode: z.string().nullable(),
  registeredAddress: z.string().nullable(),
  active: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ApiLegalEntity = z.infer<typeof ApiLegalEntitySchema>;

export const ApiLocationSchema = z.object({
  id: z.string(),
  legalEntityId: z.string(),
  name: z.string(),
  /** The organization's own short code for the site (unique in the organization). */
  code: z.string().nullable(),
  type: z.enum(LOCATION_TYPES),
  /** The site's own GST registration, when it has one (same PAN as its legal entity). */
  gstin: z.string().nullable(),
  stateCode: z.string().nullable(),
  address: z.string().nullable(),
  /** The ERP's identifier for this site (for example a branch id), to match records later. */
  erpCode: z.string().nullable(),
  active: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ApiLocation = z.infer<typeof ApiLocationSchema>;

export const ApiOrganisationSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Whether this user sees the whole organization or only part of it. */
  scope: z.enum(['organization', 'assigned']),
  legalEntities: z.array(ApiLegalEntitySchema),
  locations: z.array(ApiLocationSchema),
});
export type ApiOrganisation = z.infer<typeof ApiOrganisationSchema>;
