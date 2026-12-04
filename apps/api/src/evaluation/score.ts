import { z } from 'zod';
import {
  normalizeInvoiceNumber,
  normalizeUom,
  parseMoney,
  parseQuantity,
  parseRatePercent,
  type ExtractionResult,
} from '@veyra/shared';
import type { Outcome } from '../verify/result';

/**
 * The real-invoice validation exercise (docs/EVALUATION.md): what Veyrafy read on an invoice,
 * compared field by field with what a person says is printed on it (the answer key), and the
 * Verify API's outcome compared with the outcome the person expects.
 *
 * Every field read is one of:
 * - `correct`: read with certainty and equal to what is printed;
 * - `asked`: not read with certainty (Veyrafy would ask a person: safe, but costs time);
 * - `wrong`: read with certainty and different from what is printed (the dangerous case);
 * - `extra`: read with certainty although the answer key says it is not printed;
 * - `not_printed`: not printed and not read.
 */

const Text = z.string().trim().min(1).nullable().optional();
const HEADER_KEYS = [
  'vendorName',
  'vendorGstin',
  'invoiceNumber',
  'invoiceDate',
  'poNumber',
  'taxable',
  'cgst',
  'sgst',
  'igst',
  'total',
] as const;
const LINE_KEYS = ['description', 'hsn', 'quantity', 'uom', 'rate', 'amount', 'gstRate'] as const;
export type HeaderKey = (typeof HEADER_KEYS)[number];
export type LineKey = (typeof LINE_KEYS)[number];

/** The answer key for one invoice (`truth.json`). A key left out is not scored; null = not printed. */
export const TruthSchema = z
  .object({
    header: z.object(Object.fromEntries(HEADER_KEYS.map((k) => [k, Text]))).strict(),
    lines: z.array(z.object(Object.fromEntries(LINE_KEYS.map((k) => [k, Text]))).strict()),
    /** The outcome a careful person expects from comparing this invoice with its GRN record. */
    expected: z.enum(['PASSED', 'FAILED']),
    /** Why, in a few words (for example "line 1 rate differs from the PO"). Optional. */
    note: z.string().max(500).optional(),
  })
  .strict();
export type Truth = z.infer<typeof TruthSchema>;

export type FieldResult = 'correct' | 'asked' | 'wrong' | 'extra' | 'not_printed';

export interface FieldScore {
  /** `header.total`, `line 2 rate`, … */
  field: string;
  /** The group it is counted under (`total`, `rate`, …). */
  key: HeaderKey | LineKey;
  result: FieldResult;
  printed: string | null;
  read: string | null;
  confidencePercent: number | null;
}

type Kind = 'text' | 'id' | 'date' | 'money' | 'qty' | 'rate' | 'uom' | 'hsn';

const HEADER: Record<HeaderKey, { path: keyof ExtractionResult['header']; kind: Kind }> = {
  vendorName: { path: 'vendorName', kind: 'text' },
  vendorGstin: { path: 'vendorGstin', kind: 'id' },
  invoiceNumber: { path: 'invoiceNumber', kind: 'id' },
  invoiceDate: { path: 'invoiceDate', kind: 'date' },
  poNumber: { path: 'poNumber', kind: 'id' },
  taxable: { path: 'taxablePaise', kind: 'money' },
  cgst: { path: 'cgstPaise', kind: 'money' },
  sgst: { path: 'sgstPaise', kind: 'money' },
  igst: { path: 'igstPaise', kind: 'money' },
  total: { path: 'totalPaise', kind: 'money' },
};
const LINE: Record<LineKey, { path: keyof ExtractionResult['lines'][number]; kind: Kind }> = {
  description: { path: 'description', kind: 'text' },
  hsn: { path: 'hsnSac', kind: 'hsn' },
  quantity: { path: 'qtyMilli', kind: 'qty' },
  uom: { path: 'uom', kind: 'uom' },
  rate: { path: 'unitPricePaise', kind: 'money' },
  amount: { path: 'taxablePaise', kind: 'money' },
  gstRate: { path: 'gstRateBp', kind: 'rate' },
};

const ok = <T>(r: { ok: true; value: T } | { ok: false }): T | null => (r.ok ? r.value : null);

/** The printed text of the answer key, in the unit Veyrafy stores (paise, milli-units, bp). */
export function printedValue(kind: Kind, text: string): string | number | null {
  const t = text.trim();
  switch (kind) {
    case 'text':
      return t.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
    case 'id':
      return normalizeInvoiceNumber(t);
    case 'hsn':
      return t.replace(/\s/g, '');
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
    case 'money':
      return ok(parseMoney(t.replace(/,/g, ''), { allowNegative: true })) as number | null;
    case 'qty':
      return ok(parseQuantity(t.replace(/,/g, ''))) as number | null;
    case 'rate':
      return ok(parseRatePercent(t.replace(/%$/, '').trim())) as number | null;
    case 'uom':
      return normalizeUom(t);
  }
}

function readValue(kind: Kind, value: unknown): string | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return value;
  return kind === 'text' || kind === 'id' || kind === 'hsn' || kind === 'uom'
    ? printedValue(kind, String(value))
    : String(value);
}

function show(kind: Kind, v: string | number | null): string | null {
  if (v === null) return null;
  if (typeof v === 'string') return v;
  if (kind === 'money') return (v / 100).toFixed(2);
  if (kind === 'qty') return String(v / 1000);
  if (kind === 'rate') return `${v / 100}%`;
  return String(v);
}

function scoreField(
  field: string,
  key: HeaderKey | LineKey,
  kind: Kind,
  truthText: string | null,
  read: { value: unknown; confidenceBp: number } | undefined,
  thresholdBp: number,
): FieldScore {
  const expected = truthText === null ? null : printedValue(kind, truthText);
  if (truthText !== null && expected === null)
    throw new Error(
      `${field}: the answer key's value "${truthText}" is not in a form Veyrafy reads`,
    );
  const got = readValue(kind, read?.value);
  const sure = read !== undefined && got !== null && read.confidenceBp >= thresholdBp;
  const result: FieldResult =
    expected === null
      ? sure
        ? 'extra'
        : 'not_printed'
      : !sure
        ? 'asked'
        : got === expected
          ? 'correct'
          : 'wrong';
  return {
    field,
    key,
    result,
    printed: truthText === null ? null : show(kind, expected),
    read: show(kind, got),
    confidencePercent: read ? Math.round(read.confidenceBp / 100) : null,
  };
}

/** Every field in the answer key, scored against what Veyrafy read. */
export function scoreReading(
  reading: ExtractionResult,
  truth: Truth,
  thresholdBp: number,
): FieldScore[] {
  const scores: FieldScore[] = [];
  for (const key of HEADER_KEYS) {
    const t = truth.header[key];
    if (t === undefined) continue;
    const { path, kind } = HEADER[key];
    scores.push(scoreField(`header ${key}`, key, kind, t, reading.header[path], thresholdBp));
  }
  truth.lines.forEach((line, i) => {
    const read = reading.lines[i];
    for (const key of LINE_KEYS) {
      const t = line[key];
      if (t === undefined) continue;
      const { path, kind } = LINE[key];
      const f = read?.[path] as { value: unknown; confidenceBp: number } | undefined;
      scores.push(scoreField(`line ${i + 1} ${key}`, key, kind, t, f, thresholdBp));
    }
  });
  return scores;
}

/**
 * The Verify API's outcome against the expected one:
 * - `right`: the same outcome;
 * - `asked`: REVIEW_REQUIRED (a person checks; safe);
 * - `false_failure`: FAILED where nothing differs (a supplier wrongly accused);
 * - `missed_difference`: PASSED where something differs (the outcome that must never happen).
 */
export type OutcomeResult = 'right' | 'asked' | 'false_failure' | 'missed_difference';

export function outcomeResult(expected: 'PASSED' | 'FAILED', got: Outcome): OutcomeResult {
  if (got === expected) return 'right';
  if (got === 'REVIEW_REQUIRED') return 'asked';
  return expected === 'PASSED' ? 'false_failure' : 'missed_difference';
}

export interface CaseResult {
  id: string;
  expected: 'PASSED' | 'FAILED';
  /** null when the invoice could not be read at all. */
  got: Outcome | null;
  outcome: OutcomeResult | 'error';
  error: string | null;
  fields: FieldScore[];
  pages: number;
  ms: number;
}

const pct = (n: number, d: number) => (d === 0 ? '—' : `${Math.round((n / d) * 100)}%`);

/** The report: totals first, then per field, then per invoice. Values only with `showValues`. */
export function report(
  cases: readonly CaseResult[],
  o: { showValues: boolean; reader: string; thresholdBp: number },
): string {
  const out: string[] = [];
  const count = (r: OutcomeResult | 'error') => cases.filter((c) => c.outcome === r).length;
  const fields = cases.flatMap((c) => c.fields);
  const fc = (r: FieldResult, list = fields) => list.filter((f) => f.result === r).length;
  const printed = fields.filter((f) => f.result !== 'not_printed' && f.result !== 'extra');
  out.push('# Veyrafy reading evaluation', '');
  out.push(
    `Reader: ${o.reader} · confidence threshold ${o.thresholdBp / 100}% · ${cases.length} invoice${cases.length === 1 ? '' : 's'}`,
    '',
  );
  out.push('## Outcomes (Verify API)', '', '| Result | Invoices |', '|---|---|');
  out.push(`| Right outcome | ${count('right')} |`);
  out.push(`| Asked a person (REVIEW_REQUIRED) | ${count('asked')} |`);
  out.push(`| **False FAILED** (nothing differs) | ${count('false_failure')} |`);
  out.push(
    `| **Missed difference** (PASSED, but something differs) | ${count('missed_difference')} |`,
  );
  out.push(`| Could not be read | ${count('error')} |`, '');
  out.push('## Fields', '');
  out.push(
    `Printed fields scored: ${printed.length}. Correct ${fc('correct')} (${pct(fc('correct'), printed.length)}), asked ${fc('asked')} (${pct(fc('asked'), printed.length)}), **wrong ${fc('wrong')}** (${pct(fc('wrong'), printed.length)}). Read although not printed: ${fc('extra')}.`,
    '',
  );
  out.push('| Field | Correct | Asked | Wrong | Extra |', '|---|---|---|---|---|');
  for (const key of [...HEADER_KEYS, ...LINE_KEYS]) {
    const list = fields.filter((f) => f.key === key);
    if (list.length === 0) continue;
    const scored = list.filter((f) => f.result !== 'not_printed' && f.result !== 'extra').length;
    out.push(
      `| ${key} | ${fc('correct', list)}/${scored} | ${fc('asked', list)} | ${fc('wrong', list)} | ${fc('extra', list)} |`,
    );
  }
  out.push('', '## Invoices', '');
  out.push('| Invoice | Expected | Got | Result | Wrong | Asked | Pages | Seconds |');
  out.push('|---|---|---|---|---|---|---|---|');
  for (const c of cases)
    out.push(
      `| ${c.id} | ${c.expected} | ${c.got ?? '—'} | ${c.outcome} | ${fc('wrong', c.fields)} | ${fc('asked', c.fields)} | ${c.pages} | ${(c.ms / 1000).toFixed(1)} |`,
    );
  const wrong = cases.flatMap((c) =>
    c.fields.filter((f) => f.result === 'wrong' || f.result === 'extra').map((f) => ({ c, f })),
  );
  if (wrong.length) {
    out.push('', '## Wrong readings', '');
    out.push(
      o.showValues
        ? '| Invoice | Field | Printed | Read | Confidence |\n|---|---|---|---|---|'
        : 'Values hidden (run with --show-values to see them).\n\n| Invoice | Field | Confidence |\n|---|---|---|',
    );
    for (const { c, f } of wrong)
      out.push(
        o.showValues
          ? `| ${c.id} | ${f.field} | ${f.printed ?? '(not printed)'} | ${f.read ?? '—'} | ${f.confidencePercent ?? '—'}% |`
          : `| ${c.id} | ${f.field} | ${f.confidencePercent ?? '—'}% |`,
      );
  }
  const errors = cases.filter((c) => c.error);
  if (errors.length) {
    out.push('', '## Could not be read', '');
    for (const c of errors) out.push(`- ${c.id}: ${c.error}`);
  }
  return `${out.join('\n')}\n`;
}
