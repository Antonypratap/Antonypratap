/**
 * Roles and permissions (Phase 6C, docs/SECURITY.md). Deliberately small: a flat list of
 * permissions, one table. The server enforces them on every route; the web app only uses them to
 * hide what a role cannot do.
 *
 * Two kinds of role (Phase 8A):
 * - customer roles (ADMIN, FINANCE, PROCUREMENT, LOCATION_MANAGER, REVIEWER): the customer's users,
 *   in the customer's organization, working with invoices. A customer ADMIN manages the customer's
 *   users, legal entities and locations. What a user may do is the role; where (the whole
 *   organization, or assigned legal entities and locations) is the user's access scope
 *   (ACCESS_SCOPES, docs/ORGANISATION.md).
 * - VEYRA_ADMIN: the Veyra team, in Veyra's own platform organization. It operates the deployment
 *   (Veyra Operations: plans, entitlements, usage, health) and has no customer permission at all:
 *   it cannot see invoices or documents. A customer ADMIN never gets it.
 */
export const CUSTOMER_ROLES = [
  'ADMIN',
  'FINANCE',
  'PROCUREMENT',
  'LOCATION_MANAGER',
  'REVIEWER',
] as const;
export type CustomerRole = (typeof CUSTOMER_ROLES)[number];
export const PLATFORM_ROLES = ['VEYRA_ADMIN'] as const;
export const ROLES = [...CUSTOMER_ROLES, ...PLATFORM_ROLES] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  /** See invoices, their questions and evidence. */
  'invoices.view',
  /** Upload invoice documents. */
  'documents.upload',
  /** Open the original uploaded document. */
  'documents.view',
  /** Answer questions (options that reject an invoice also need invoices.reject). */
  'questions.answer',
  'invoices.reject',
  'invoices.reprocess',
  /** Browse ERP records and the ERP connection. */
  'erp.view',
  /** The audit trail of one invoice. */
  'audit.invoice',
  /** The whole audit trail and business-record events. */
  'audit.view',
  /** Import business records into the ERP (an ERP write) and download templates. */
  'imports.manage',
  /** Set up the connection to the business's own ERP (address, login, field mapping, use). */
  'erp.manage',
  /** Download exports of invoices, decisions and the audit trail. */
  'exports.download',
  /** Create, disable and reset users. */
  'users.manage',
  /** Change the organization's settings (document retention). */
  'settings.manage',
  /** Delete an original invoice document (its processing record and audit trail stay). */
  'documents.delete',
  /** Sign-ins, sign-outs, user changes, denied access, document access. */
  'security.audit',
  /** See the organization, its legal entities and locations (only those in the user's scope). */
  'organization.view',
  /** Change the organization, and add or change its legal entities and locations. */
  'organization.manage',
  /** Change the details of a location in the user's scope (a location manager's own sites). */
  'locations.manage',
  /** Demo tooling (reset, scenarios); only exists outside production. */
  'demo.manage',
  /** Veyra Operations (VEYRA_ADMIN only): read plans, entitlements, usage and platform health. */
  'ops.view',
  /** Veyra Operations (VEYRA_ADMIN only): assign plans, set and remove entitlement overrides. */
  'ops.manage',
  /** The veyrafy.com blog (VEYRA_ADMIN only): read drafts, previews and the publishing history. */
  'blog.view',
  /** The blog: write and edit articles, media, categories, tags, authors and redirects. */
  'blog.write',
  /** The blog: publish, schedule, unpublish and archive articles. */
  'blog.publish',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * The control-plane permissions: only platform roles have them (Veyrafy's own team), never a
 * customer role. The website's blog is Veyrafy's own, so its permissions are among them.
 */
export const OPS_PERMISSIONS = [
  'ops.view',
  'ops.manage',
  'blog.view',
  'blog.write',
  'blog.publish',
] as const satisfies readonly Permission[];
export const isOpsPermission = (p: string): boolean =>
  (OPS_PERMISSIONS as readonly string[]).includes(p);

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  ADMIN: PERMISSIONS.filter((p) => !isOpsPermission(p)),
  FINANCE: [
    'invoices.view',
    'documents.upload',
    'documents.view',
    'questions.answer',
    'invoices.reject',
    'invoices.reprocess',
    'erp.view',
    'audit.invoice',
    'audit.view',
    'imports.manage',
    'exports.download',
    'demo.manage',
    'organization.view',
  ],
  /** Purchasing: sees and checks invoices against orders and receipts; no ERP imports or exports. */
  PROCUREMENT: [
    'invoices.view',
    'documents.upload',
    'documents.view',
    'questions.answer',
    'erp.view',
    'audit.invoice',
    'organization.view',
  ],
  /** Runs one or more sites (outlet, warehouse…): their invoices, and their locations' details. */
  LOCATION_MANAGER: [
    'invoices.view',
    'documents.upload',
    'documents.view',
    'questions.answer',
    'audit.invoice',
    'organization.view',
    'locations.manage',
  ],
  REVIEWER: [
    'invoices.view',
    'documents.view',
    'questions.answer',
    'audit.invoice',
    'organization.view',
  ],
  VEYRA_ADMIN: OPS_PERMISSIONS,
};

export function can(role: string, permission: Permission): boolean {
  return (
    (ROLE_PERMISSIONS as Record<string, readonly Permission[] | undefined>)[role]?.includes(
      permission,
    ) ?? false
  );
}

/**
 * Security audit events (Phase 6C), kept apart from the invoice workflow's audit trail
 * (`AUDIT_EVENTS`), whose VEYRA/YOU semantics are unchanged. Invoice rejection, reprocessing,
 * answers and ERP writes stay in the workflow trail, where they already are.
 */
export const SECURITY_EVENTS = [
  'login.succeeded',
  'login.failed',
  'logout',
  'user.created',
  'user.updated',
  'user.disabled',
  'user.enabled',
  'password.changed',
  'password.reset',
  'access.denied',
  'document.accessed',
  'legal_entity.created',
  'legal_entity.updated',
  'location.created',
  'location.updated',
  'user.access_changed',
] as const;
export type SecurityEvent = (typeof SECURITY_EVENTS)[number];

/**
 * Where a customer user may work (docs/ORGANISATION.md):
 * - `organization`: every legal entity and location (central finance, procurement, administrators);
 * - `assigned`: only the legal entities and locations assigned to the user. An entity assignment
 *   covers all its locations. Nothing assigned means nothing visible: never everything.
 * Administrators always have `organization`.
 */
export const ACCESS_SCOPES = ['organization', 'assigned'] as const;
export type AccessScope = (typeof ACCESS_SCOPES)[number];

/** An operational site's kind. A warehouse is a location, not a legal entity. */
export const LOCATION_TYPES = ['outlet', 'warehouse', 'factory', 'office', 'other'] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];
