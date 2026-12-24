import { useState, type FormEvent } from 'react';
import {
  LOCATION_TYPES,
  type ApiLegalEntity,
  type ApiLocation,
  type ApiOrganisation,
  type LocationType,
} from '@veyra/shared';
import { useAllowed, useWholeOrganization } from '../../access/session';
import { notify } from '../../feedback/toasts';
import { api, ApiError } from '../api/client';
import { useResource } from '../state/data';
import styles from './Settings.module.css';
import own from './Organisation.module.css';

/**
 * The organization's structure (docs/ORGANISATION.md): its legal entities (each its own accounting
 * and tax identity) and their locations (outlets, warehouses, factories, offices). An
 * organization-wide administrator manages all of it; a location manager edits the name and address
 * of their own sites; everyone else sees the part they work in. The server decides every change.
 */
export const LOCATION_TYPE_LABEL: Record<LocationType, string> = {
  outlet: 'Outlet',
  warehouse: 'Warehouse',
  factory: 'Factory',
  office: 'Office',
  other: 'Other',
};

const problemText = (e: unknown, fallback: string) =>
  e instanceof ApiError ? e.message : e instanceof Error && e.message ? e.message : fallback;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Empty text is "not set" (null) for the server. */
const orNull = (s: string) => (s.trim() ? s.trim() : null);

export function Organisation() {
  const [version, setVersion] = useState(0);
  const { data, error } = useResource(() => api.organisation.get(), `organisation:${version}`);
  const wholeOrganization = useWholeOrganization();
  const canManage = useAllowed('organization.manage') && wholeOrganization;
  const canEditSites = useAllowed('locations.manage');
  const reload = () => setVersion((v) => v + 1);
  if (!data)
    return (
      <p className={styles.note}>{error ? 'The organization could not be loaded.' : 'Loading…'}</p>
    );
  return (
    <div className={styles.stack}>
      <section className={styles.card} aria-labelledby="org-title">
        <h2 id="org-title" className={styles.cardTitle}>
          {data.name}
        </h2>
        <p className={styles.note}>
          {data.scope === 'organization'
            ? `${data.legalEntities.length} legal ${data.legalEntities.length === 1 ? 'entity' : 'entities'} · ${data.locations.length} ${data.locations.length === 1 ? 'location' : 'locations'}.`
            : data.locations.length === 1
              ? 'You work in one location of this organization; only its invoices are shown to you.'
              : `You work in ${data.locations.length} locations of this organization; only their invoices are shown to you.`}
          {canManage && ' The organization’s name is set where Veyrafy is deployed for you.'}
        </p>
      </section>
      <Entities data={data} canManage={canManage} onChange={reload} />
      <Locations data={data} canManage={canManage} canEditSites={canEditSites} onChange={reload} />
    </div>
  );
}

function Entities({
  data,
  canManage,
  onChange,
}: {
  data: ApiOrganisation;
  canManage: boolean;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState<ApiLegalEntity | 'new' | null>(null);
  return (
    <section className={styles.card} aria-labelledby="entities-title">
      <div className={own.head}>
        <h2 id="entities-title" className={styles.cardTitle}>
          Legal entities
        </h2>
        {canManage && editing === null && (
          <button type="button" className={styles.quiet} onClick={() => setEditing('new')}>
            Add a legal entity
          </button>
        )}
      </div>
      <p className={styles.note}>
        Each company or firm that buys in its own name, with its own PAN and GST registrations.
      </p>
      {editing === 'new' && (
        <EntityForm
          entity={null}
          onDone={() => {
            setEditing(null);
            onChange();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
      {data.legalEntities.length === 0 ? (
        <p className={styles.note}>No legal entities yet.</p>
      ) : (
        <ul className={styles.people}>
          {data.legalEntities.map((e) =>
            editing !== 'new' && editing?.id === e.id ? (
              <li key={e.id} className={own.editing}>
                <EntityForm
                  entity={e}
                  onDone={() => {
                    setEditing(null);
                    onChange();
                  }}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <li key={e.id} className={styles.person} data-active={e.active}>
                <span className={styles.personWho}>
                  <span className={styles.personName}>
                    {e.name}
                    {e.active ? '' : ' (inactive)'}
                  </span>
                  <span className={styles.sub}>
                    {[
                      e.legalName,
                      e.pan && `PAN ${e.pan}`,
                      e.gstin && `GSTIN ${e.gstin}`,
                      plural(
                        data.locations.filter((l) => l.legalEntityId === e.id).length,
                        'location',
                      ),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {canManage && editing === null && (
                  <button type="button" className={styles.quiet} onClick={() => setEditing(e)}>
                    Edit
                  </button>
                )}
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}

function EntityForm({
  entity,
  onDone,
  onCancel,
}: {
  entity: ApiLegalEntity | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState({
    name: entity?.name ?? '',
    legalName: entity?.legalName ?? '',
    pan: entity?.pan ?? '',
    gstin: entity?.gstin ?? '',
    cin: entity?.cin ?? '',
    registeredAddress: entity?.registeredAddress ?? '',
    active: entity?.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setProblem(null);
    const body = {
      name: v.name,
      legalName: v.legalName,
      pan: orNull(v.pan),
      gstin: orNull(v.gstin),
      cin: orNull(v.cin),
      registeredAddress: orNull(v.registeredAddress),
      active: v.active,
    };
    try {
      if (entity) await api.organisation.updateEntity(entity.id, body);
      else await api.organisation.createEntity(body);
      notify.organisationSaved();
      onDone();
    } catch (e) {
      setProblem(problemText(e, 'The legal entity could not be saved.'));
    } finally {
      setBusy(false);
    }
  };
  const text = (key: keyof typeof v, label: string, extra: Record<string, unknown> = {}) => (
    <label className={styles.field}>
      <span>{label}</span>
      <input
        value={String(v[key])}
        onChange={(e) => setV({ ...v, [key]: e.currentTarget.value })}
        {...extra}
      />
    </label>
  );
  return (
    <form className={own.form} onSubmit={(e) => void submit(e)} aria-label="Legal entity">
      <div className={styles.grid}>
        {text('name', 'Name people use', { required: true, maxLength: 120 })}
        {text('legalName', 'Registered legal name', { required: true, maxLength: 200 })}
        {text('pan', 'PAN', { maxLength: 10, placeholder: 'From the GSTIN if left empty' })}
        {text('gstin', 'Principal GSTIN (if any)', { maxLength: 15 })}
        {text('cin', 'CIN / LLPIN (optional)', { maxLength: 21 })}
        {text('registeredAddress', 'Registered address', { maxLength: 500 })}
      </div>
      {entity && (
        <label className={own.check}>
          <input
            type="checkbox"
            checked={v.active}
            onChange={(e) => setV({ ...v, active: e.currentTarget.checked })}
          />
          Active (inactive entities keep their history but take no new invoices)
        </label>
      )}
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
      <div className={own.actions}>
        <button type="submit" className={styles.primary} disabled={busy}>
          {entity ? 'Save' : 'Add legal entity'}
        </button>
        <button type="button" className={styles.quiet} onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Locations({
  data,
  canManage,
  canEditSites,
  onChange,
}: {
  data: ApiOrganisation;
  canManage: boolean;
  canEditSites: boolean;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState<ApiLocation | 'new' | null>(null);
  const entityName = (id: string) => data.legalEntities.find((e) => e.id === id)?.name ?? '—';
  const done = () => {
    setEditing(null);
    onChange();
  };
  return (
    <section className={styles.card} aria-labelledby="locations-title">
      <div className={own.head}>
        <h2 id="locations-title" className={styles.cardTitle}>
          Locations
        </h2>
        {canManage && editing === null && data.legalEntities.length > 0 && (
          <button type="button" className={styles.quiet} onClick={() => setEditing('new')}>
            Add a location
          </button>
        )}
      </div>
      <p className={styles.note}>
        Outlets, warehouses, factories and offices. Each belongs to one legal entity; it may have
        its own GST registration, or use its entity&rsquo;s.
      </p>
      {editing === 'new' && (
        <LocationForm
          data={data}
          location={null}
          full
          onDone={done}
          onCancel={() => setEditing(null)}
        />
      )}
      {data.locations.length === 0 ? (
        <p className={styles.note}>
          {data.legalEntities.length === 0
            ? 'Add a legal entity first, then its locations.'
            : 'No locations yet.'}
        </p>
      ) : (
        <ul className={styles.people}>
          {data.locations.map((l) =>
            editing !== 'new' && editing?.id === l.id ? (
              <li key={l.id} className={own.editing}>
                <LocationForm
                  data={data}
                  location={l}
                  full={canManage}
                  onDone={done}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <li key={l.id} className={styles.person} data-active={l.active}>
                <span className={styles.personWho}>
                  <span className={styles.personName}>
                    {l.name}
                    {l.active ? '' : ' (inactive)'}
                  </span>
                  <span className={styles.sub}>
                    {[
                      LOCATION_TYPE_LABEL[l.type],
                      entityName(l.legalEntityId),
                      l.code,
                      l.gstin && `GSTIN ${l.gstin}`,
                      l.erpCode && `ERP ${l.erpCode}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {(canManage || canEditSites) && editing === null && (
                  <button type="button" className={styles.quiet} onClick={() => setEditing(l)}>
                    Edit
                  </button>
                )}
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}

function LocationForm({
  data,
  location,
  full,
  onDone,
  onCancel,
}: {
  data: ApiOrganisation;
  location: ApiLocation | null;
  /** An administrator's form (everything); otherwise a location manager's (name and address). */
  full: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState({
    legalEntityId: location?.legalEntityId ?? data.legalEntities[0]?.id ?? '',
    name: location?.name ?? '',
    type: location?.type ?? ('outlet' as LocationType),
    code: location?.code ?? '',
    gstin: location?.gstin ?? '',
    address: location?.address ?? '',
    erpCode: location?.erpCode ?? '',
    active: location?.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setProblem(null);
    const body = full
      ? {
          legalEntityId: v.legalEntityId,
          name: v.name,
          type: v.type,
          code: orNull(v.code),
          gstin: orNull(v.gstin),
          address: orNull(v.address),
          erpCode: orNull(v.erpCode),
          active: v.active,
        }
      : { name: v.name, address: orNull(v.address) };
    try {
      if (location) await api.organisation.updateLocation(location.id, body);
      else await api.organisation.createLocation(body);
      notify.organisationSaved();
      onDone();
    } catch (e) {
      setProblem(problemText(e, 'The location could not be saved.'));
    } finally {
      setBusy(false);
    }
  };
  const text = (key: keyof typeof v, label: string, extra: Record<string, unknown> = {}) => (
    <label className={styles.field}>
      <span>{label}</span>
      <input
        value={String(v[key])}
        onChange={(e) => setV({ ...v, [key]: e.currentTarget.value })}
        {...extra}
      />
    </label>
  );
  return (
    <form className={own.form} onSubmit={(e) => void submit(e)} aria-label="Location">
      <div className={styles.grid}>
        {text('name', 'Name', { required: true, maxLength: 120 })}
        {full && (
          <label className={styles.field}>
            <span>Type</span>
            <select
              value={v.type}
              onChange={(e) => setV({ ...v, type: e.currentTarget.value as LocationType })}
            >
              {LOCATION_TYPES.map((t) => (
                <option key={t} value={t}>
                  {LOCATION_TYPE_LABEL[t]}
                </option>
              ))}
            </select>
          </label>
        )}
        {full && (
          <label className={styles.field}>
            <span>Legal entity</span>
            <select
              value={v.legalEntityId}
              onChange={(e) => setV({ ...v, legalEntityId: e.currentTarget.value })}
            >
              {data.legalEntities.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {full && text('code', 'Your code (optional)', { maxLength: 40 })}
        {full && text('gstin', 'Its own GSTIN (if any)', { maxLength: 15 })}
        {full && text('erpCode', 'ERP branch id (optional)', { maxLength: 80 })}
        {text('address', 'Address', { maxLength: 500 })}
      </div>
      {full && location && (
        <label className={own.check}>
          <input
            type="checkbox"
            checked={v.active}
            onChange={(e) => setV({ ...v, active: e.currentTarget.checked })}
          />
          Active (inactive locations keep their invoices but take no new ones)
        </label>
      )}
      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}
      <div className={own.actions}>
        <button type="submit" className={styles.primary} disabled={busy}>
          {location ? 'Save' : 'Add location'}
        </button>
        <button type="button" className={styles.quiet} onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
