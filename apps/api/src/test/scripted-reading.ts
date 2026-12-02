import {
  confidenceBp,
  ExtractionResultSchema,
  normalizeUom,
  parseMoney,
  parseQuantity,
  parseRatePercent,
  type ExtractedField,
  type ExtractionResult,
} from '@veyra/shared';
import type { Extractor } from '@veyra/extractor';

/**
 * Tests only: an extractor that "reads" whatever printed values the test sets, the way a reader
 * would report them, so a test can say exactly what is printed on an invoice. Every value is parsed
 * from its printed text; one that does not parse (a two-digit year, an unreadable amount) is kept
 * as evidence at zero confidence, so it is asked about, as with a real reading.
 */
export interface Printed {
  printed: string;
  page?: number;
}
export interface ScriptedReading {
  header: Partial<Record<HeaderKey, Printed>>;
  lines: Partial<Record<LineKey, Printed>>[];
}
type HeaderKey =
  | 'vendorName'
  | 'vendorGstin'
  | 'buyerGstin'
  | 'invoiceNumber'
  | 'invoiceDate'
  | 'poNumber'
  | 'taxable'
  | 'cgst'
  | 'sgst'
  | 'igst'
  | 'total';
type LineKey = 'description' | 'hsn' | 'quantity' | 'uom' | 'rate' | 'taxable' | 'gstRate';

const READ_BP = 9200;

function field<T>(p: Printed | undefined, parse: (t: string) => T | null): ExtractedField<T> {
  const text = p?.printed.replace(/\s+/g, ' ').trim();
  if (!text)
    return {
      value: null,
      confidenceBp: confidenceBp(READ_BP),
      evidence: null,
      source: 'tesseract',
    };
  const value = parse(text);
  return {
    value,
    confidenceBp: confidenceBp(value === null ? 0 : READ_BP),
    evidence: { page: p?.page ?? 1, text, bbox: null },
    source: 'tesseract',
  };
}
const text = (t: string) => t;
const money = (t: string) => {
  const r = parseMoney(t.replace(/,/g, ''));
  return r.ok ? (r.value as number) : null;
};
const date = (t: string) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};
const gstin = (t: string) => t.replace(/[\s-]/g, '').toUpperCase();
const qty = (t: string) => {
  const r = parseQuantity(t.replace(/,/g, ''));
  return r.ok ? (r.value as number) : null;
};
const rate = (t: string) => {
  const r = parseRatePercent(t);
  return r.ok ? (r.value as number) : null;
};

export function scriptedExtraction(reading: ScriptedReading): ExtractionResult {
  const h = reading.header;
  return ExtractionResultSchema.parse({
    extractor: { id: 'local_ocr', version: 'scripted-test' },
    header: {
      vendorName: field(h.vendorName, text),
      vendorGstin: field(h.vendorGstin, gstin),
      vendorAddress: field(undefined, text),
      vendorPan: field(undefined, text),
      buyerGstin: field(h.buyerGstin, gstin),
      billingAddress: field(undefined, text),
      placeOfSupply: field(undefined, text),
      shipToState: field(undefined, text),
      shipToGstin: field(undefined, text),
      shipToAddress: field(undefined, text),
      invoiceNumber: field(h.invoiceNumber, text),
      invoiceDate: field(h.invoiceDate, date),
      poNumber: field(h.poNumber, text),
      taxablePaise: field(h.taxable, money),
      cgstPaise: field(h.cgst, money),
      sgstPaise: field(h.sgst, money),
      igstPaise: field(h.igst, money),
      cessPaise: field(undefined, money),
      roundOffPaise: field(undefined, money),
      totalPaise: field(h.total, money),
    },
    lines: reading.lines.map((l, i) => ({
      lineNo: i + 1,
      description: field(l.description, text),
      vendorItemCode: field(undefined, text),
      hsnSac: field(l.hsn, (t) => (/^\d{4,8}$/.test(t) ? t : null)),
      qtyMilli: field(l.quantity, qty),
      uom: field(l.uom, normalizeUom),
      unitPricePaise: field(l.rate, money),
      discountPaise: field(undefined, money),
      taxablePaise: field(l.taxable, money),
      gstRateBp: field(l.gstRate, rate),
      cgstPaise: field(undefined, money),
      sgstPaise: field(undefined, money),
      igstPaise: field(undefined, money),
      lineTotalPaise: field(undefined, money),
    })),
    pages: 1,
    warnings: [],
  });
}

/** An extractor that returns the reading `current()` gives at the time each document is read. */
export function scriptedExtractor(current: () => ScriptedReading): Extractor {
  return {
    id: 'local_ocr',
    version: 'scripted-test',
    isAvailable: async () => ({ ok: true }),
    extract: async () => scriptedExtraction(current()),
  };
}
