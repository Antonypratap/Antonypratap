import { describe, expect, it } from 'vitest';
import { scriptedExtraction, type ScriptedReading } from '../test/scripted-reading';
import { outcomeResult, report, scoreReading, TruthSchema, type CaseResult } from './score';

/** The validation exercise's scoring, on made-up readings (no document is read here). */
const p = (printed: string) => ({ printed });
const reading = (over: Partial<ScriptedReading['header']> = {}) =>
  scriptedExtraction({
    header: {
      vendorName: p('Kaveri Labels Pvt Ltd'),
      invoiceNumber: p('KL/26-27/101'),
      invoiceDate: p('27/09/2026'),
      taxable: p('37,000.00'),
      total: p('43,660.00'),
      ...over,
    },
    lines: [{ quantity: p('2,000'), rate: p('18.50'), uom: p('Nos') }],
  });
const truth = TruthSchema.parse({
  header: {
    vendorName: 'Kaveri  Labels Pvt Ltd',
    invoiceNumber: 'KL/26-27/101',
    invoiceDate: '2026-09-27',
    taxable: '37000.00',
    igst: null,
    total: '43,660.00',
  },
  lines: [{ quantity: '2000', rate: '18.50', uom: 'NOS' }],
  expected: 'PASSED',
});
const byField = (s: ReturnType<typeof scoreReading>) =>
  Object.fromEntries(s.map((f) => [f.field, f.result]));

describe('real-invoice evaluation: scoring', () => {
  it('a value read with certainty and equal to what is printed is correct, in any printed form', () => {
    expect(byField(scoreReading(reading(), truth, 9000))).toEqual({
      'header vendorName': 'correct',
      'header invoiceNumber': 'correct',
      'header invoiceDate': 'correct',
      'header taxable': 'correct',
      'header igst': 'not_printed',
      'header total': 'correct',
      'line 1 quantity': 'correct',
      'line 1 rate': 'correct',
      'line 1 uom': 'correct',
    });
  });

  it('a confident misreading is wrong; an unsure one is asked; a value read where nothing is printed is extra', () => {
    const r = reading({ total: p('43,600.00'), invoiceDate: p('27/09/26'), igst: p('100.00') });
    const s = byField(scoreReading(r, truth, 9000));
    expect(s['header total']).toBe('wrong');
    expect(s['header invoiceDate']).toBe('asked');
    expect(s['header igst']).toBe('extra');
    // Below the threshold, a value read is asked, never counted as right or wrong.
    expect(byField(scoreReading(r, truth, 9500))['header total']).toBe('asked');
  });

  it('an answer key with a value Veyrafy cannot read in any form is refused, not scored', () => {
    const bad = TruthSchema.parse({ ...truth, header: { total: 'about 43k' } });
    expect(() => scoreReading(reading(), bad, 9000)).toThrow(/answer key/);
  });

  it('outcomes: a missed difference and a false failure are told apart from asking a person', () => {
    expect(outcomeResult('PASSED', 'PASSED')).toBe('right');
    expect(outcomeResult('FAILED', 'REVIEW_REQUIRED')).toBe('asked');
    expect(outcomeResult('PASSED', 'FAILED')).toBe('false_failure');
    expect(outcomeResult('FAILED', 'PASSED')).toBe('missed_difference');
  });

  it('the report hides values unless asked to show them', () => {
    const fields = scoreReading(reading({ total: p('43,600.00') }), truth, 9000);
    const c: CaseResult = {
      id: 'case-07',
      expected: 'PASSED',
      got: 'FAILED',
      outcome: 'false_failure',
      error: null,
      fields,
      pages: 1,
      ms: 1200,
    };
    const hidden = report([c], { showValues: false, reader: 'Tesseract', thresholdBp: 9000 });
    expect(hidden).toContain('| **False FAILED** (nothing differs) | 1 |');
    expect(hidden).toContain('| case-07 | header total | 92% |');
    expect(hidden).not.toContain('43600');
    expect(hidden).not.toContain('436.00');
    const shown = report([c], { showValues: true, reader: 'Tesseract', thresholdBp: 9000 });
    expect(shown).toContain('| case-07 | header total | 43660.00 | 43600.00 | 92% |');
  });
});
