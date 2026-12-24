# Organisations, legal entities and locations

Veyrafy is growing from "one business, one set of invoices" into a multi-entity, multi-location
verification platform. This document records:
- the audit done before any change;
- the target hierarchy;
- what Phase 1 implements, and how access is enforced;
- what remains for later phases.

## 1. Audit: what existed before Phase 1

| Area | What the code had | Where |
|---|---|---|
| Tenancy | **One customer organization per deployment**, each with its own database and storage (for example `veyrafy-toit`). `organizations` holds that customer and Veyrafy's own platform organization. Transactional tables (`invoices`, `documents`, `questions`, …) carry no organization id: the deployment is the boundary. | `db/schema.ts` `organizations`, `PLATFORM_ORGANIZATION_ID`; `workflow/veyra.ts` `ORGANIZATION_ID` |
| Users and membership | Every user belongs to exactly one organization (`users.organization_id`). The access gate refuses any customer route to a user of another organization. | `http/access.ts` |
| Roles and permissions | ADMIN, FINANCE, REVIEWER (customer) and VEYRA_ADMIN (platform). A flat permission list; each route declares its permission. | `packages/shared/src/auth.ts` |
| Suppliers, POs, GRNs | Not Veyrafy tables: they live in the ERP behind the `ErpConnector` port (built-in ERP, or the read-only ERP mirror), plus GRN records imported from the client's ERP (`erp_receipt_records`, whose export carries a `branch_id`). | `packages/erp-connector`, `erp-api/*`, `workflow/erp-receipts.ts` |
| Invoices and verification | `documents` → `invoices` → extractions, matches, validation results, questions, ERP writes, audit events. Verify API: `api_clients`, `verifications`. | `db/schema.ts` |
| Legal entities, locations, departments | **None.** The company's GSTIN is a single value in the ERP's company record. | — |
| Data access by site | **None.** Every user with `invoices.view` saw every invoice. | — |

What Phase 1 extends rather than duplicates:
- the existing `organizations` table, with `users.organization_id` as the organization membership;
- the existing role and permission model;
- the access gate in `http/access.ts`;
- the security audit trail (`security_events`).

## 2. Target hierarchy

```
Organisation (the customer, the tenant)          organizations          [existing]
├── Legal entities (accounting and tax identity)  legal_entities         [Phase 1]
│   └── Locations: outlet, warehouse, factory,    locations              [Phase 1]
│       office, other (operational sites)
├── Users and memberships                         users (+ access_scope),
│   └── access to entities and locations          user_access            [Phase 1]
├── Departments and teams                                                [later]
├── Suppliers (shared, with per-entity details)   ERP / mirror           [later]
└── Central finance and procurement               roles + organization scope [Phase 1]
```

Key distinctions:
- A legal entity has its own PAN and, optionally, a principal GSTIN.
- A location belongs to exactly one legal entity. It may hold its own GSTIN, which must carry its entity's PAN. It need not have one: **not every location is a GST registration**.
- A warehouse is a location type, not a legal entity.
- A user's **role** says what they may do. Their **scope** says where:
  - `organization`: every entity and location;
  - `assigned`: the entities (with all their locations) and the locations listed in `user_access`.

## 3. Phase 1: what is implemented

### Data model (migration `0014_organisation_structure`)

Additive only. No table, column or row is removed. Existing users get `access_scope =
'organization'`, so they see exactly what they saw before.

| Table / column | Purpose |
|---|---|
| `legal_entities` | `organization_id`, name, legal name, PAN, GSTIN, CIN, state code, registered address, active. GSTIN unique per organization; PAN format; GSTIN's PAN = PAN. |
| `locations` | `organization_id`, `legal_entity_id`, name, code (unique per organization), type (`outlet`, `warehouse`, `factory`, `office`, `other`), own GSTIN, state, address, `erp_code` (the ERP's branch id, unique per organization), active. |
| `user_access` | `organization_id`, `user_id`, and exactly one of `legal_entity_id` or `location_id`. |
| `users.access_scope` | `organization` (default) or `assigned`. ADMIN and VEYRA_ADMIN must be `organization` (database check). |
| `invoices.legal_entity_id`, `invoices.location_id` | Where an invoice belongs; both null for earlier invoices. |
| Roles | adds PROCUREMENT and LOCATION_MANAGER |
| Permissions | adds `organization.view`, `organization.manage`, `locations.manage` |
| Security events | adds `legal_entity.created`, `legal_entity.updated`, `location.created`, `location.updated`, `user.access_changed` |

Entities and locations are never deleted: they are deactivated. Invoices recorded against them keep their meaning, and an inactive location takes no new uploads.

### Roles

| Role | What | Typical scope |
|---|---|---|
| ADMIN | Everything, including users, entities, locations and access | always organization |
| FINANCE | Invoices, decisions, ERP, imports, exports, audit | organization (**central finance**), or an entity (entity finance) |
| PROCUREMENT | Invoices against orders and receipts, ERP records; no imports or exports | organization (**central procurement**), or assigned |
| LOCATION_MANAGER | Their sites' invoices; edits their sites' name and address | assigned (starts with nothing assigned) |
| REVIEWER | Sees invoices, answers questions | either |

### API

| Route | Permission | Notes |
|---|---|---|
| `GET /api/v1/organisation` | `organization.view` | Only the entities and locations in the caller's scope |
| `POST /api/v1/organisation/legal-entities`, `PATCH …/:id` | `organization.manage` | |
| `POST /api/v1/organisation/locations` | `organization.manage` | |
| `PATCH /api/v1/organisation/locations/:id` | `locations.manage` | A location manager may change name and address of a site in scope; an organization-wide administrator may change anything |
| `PUT /api/v1/users/:id/access` | `users.manage` | `{ accessScope, legalEntityIds, locationIds }`, replacing earlier assignments |
| `POST /api/v1/documents` | `documents.upload` | New optional form fields `locationId` / `legalEntityId`, sent before the file |
| `GET /api/v1/auth/session` | session | Now includes `access: { scope, legalEntityIds, locationIds }` |
| `GET /api/v1/users` | `users.manage` | Each user now has `accessScope`, `legalEntityIds`, `locationIds` |

### Screens

- **Settings → Organization:**
  - legal entities: list, add, edit, deactivate;
  - locations: list, add, edit, type, entity, own GSTIN, ERP branch id, deactivate;
  - a location manager edits only the name and address of their sites;
  - everyone else sees their part read-only.
- **Settings → Team:** the new roles, and per person "where they may work": the whole organization, or chosen entities and locations.
- **Add invoices:** a "For" location picker, shown once locations exist. A person with exactly one location has it preselected.
- **Hidden for location-limited users:** the ERP and Audit sections, and business-record imports. These are organization-wide; the server refuses them anyway.

## 4. How access is enforced

1. **Organization (tenant).**
   - The access gate refuses every customer route to a user whose `organization_id` is not this deployment's. This is unchanged.
   - Every organisation query is bound to the deployment's organization: an id from the client is looked up only within it, and another organization's row answers "not found".
   - In the database, every new table carries `organization_id`, and the composite foreign keys refuse cross-organization links. These include `(organization_id, legal_entity_id)` → `legal_entities`, `(organization_id, location_id)` → `locations`, and `(organization_id, user_id)` → `users`.
2. **Scope, read on the server.** For every customer request, the gate reads the user's scope from the database, never from the request. Assignment changes apply to the very next request.
3. **Closed by default.**
   - A route must declare `scoped: true` to admit a location-limited user, and such a route filters by scope itself.
   - Every other customer route answers 403 to such a user. These include ERP records, imports, exports, the full audit trail, data sources, receipt records, users and the reader check.
   - A route added later is therefore organization-only until someone deliberately scopes it.
4. **Scoped routes** (invoices, documents, pages and files, questions, per-invoice audit, upload):
   - **What a user reaches:** an invoice is reached if its location is reachable, or its legal entity is assigned.
   - **Out of scope means "not found":** an invoice outside the scope answers 404, its existence not revealed. That covers the detail, file, pages, questions, answers, rejection, reprocessing and recheck.
   - **Duplicates:** a duplicate upload reveals the existing invoice's id only to someone who may see it.
   - **Unplaced invoices:** an invoice with no entity and no location (all invoices from before Phase 1) is seen only organization-wide.
5. **Upload placement.**
   - The location must be in the uploader's scope and active, and its entity active.
   - A location-limited user must give one.
   - The invoice's legal entity always comes from its location. A database foreign key enforces that the location belongs to that entity.
6. **Administrators.** Administrators are always organization-wide (a database check). Promoting someone to ADMIN clears their assignments in the same transaction. Only `users.manage` (ADMIN) assigns access.
7. **Audit.** Every structure and access change is written to `security_events` (who, what, which ids; never contents). Every denial caused by scope is recorded as `access.denied`.

**Row-level security.** The database has no row-level security policies: queries run through one application role, and each customer still has its own database. The tenant boundary is the deployment. Within it, scope is enforced in the server (closed by default) and by the database's composite keys and checks. Hosting several customers in one database would first need `organization_id` on the transactional tables, plus row-level security set per transaction. That is a later phase, not done here.

## 5. Tests

- **`apps/api/src/organisation/organisation.test.ts` (27 tests):**
  - several legal entities, and identity validation;
  - several locations of every type;
  - moving a location between entities;
  - central finance, an outlet manager, a warehouse user, a multi-location user, entity-level finance, and "assigned with nothing assigned";
  - "not found" for another location's invoice, document, pages, questions, answers, audit, reject, reprocess and recheck;
  - upload placement, and duplicate uploads not leaking ids;
  - organization-only routes refused to scoped users;
  - location-manager limits;
  - access changes applied immediately;
  - administrator rules;
  - cross-tenant denial at the API, and at the database (composite keys and checks).
- **Existing suites updated, behaviour unchanged:** roles (`auth.test.ts`), the schema check (`db/postgres.test.ts`), and the SQLite import's fill for `access_scope`. Every existing invoice and verification workflow test passes unchanged.

## 6. Remaining gaps (later phases)

- Invoices are placed by the uploader. Automatic placement is not done: from the ERP branch (`erp_code` ↔ Innosolv `branch_id`), the buyer GSTIN, or the ship-to address. Nor is moving an existing invoice to a location.
- **Verify API** verifications are not tied to an entity or location.
- **Receipt records and ERP data** are organization-wide only.
- **The buyer check (R04)** still compares against the single company GSTIN from the ERP, not the invoice's legal entity or location registrations.
- **Suppliers** shared across entities with entity-specific details (payment terms, vendor codes): not modelled (ERP side).
- **Departments and teams:** not modelled.
- **Question routing:** questions still go to the one designated user; there is no per-location assignment or notifications.
- **Location managers** cannot add people to their own sites (administrators only).
- **Organization name** is a deployment setting (`VEYRA_ORGANIZATION_NAME`), not editable on screen.
- **Several customers in one database** (row-level security, tenant id on every table): not done.
- **Reporting** by entity or location (inbox filters, exports by location): not done.
