import { parseAmount } from './parse';

/**
 * A tax row under the items often prints the value the tax is charged on beside its label
 * ("CGST @ 9%   4780.00   430.20"). When an invoice is shown, a value beside the label that is not
 * the tax read for that head is never shown as if it were: it is named as the taxable value when it
 * is the goods value, and otherwise marked as not the tax read. The printed text is kept unchanged,
 * and a row already described is left as it is.
 */
export function describeTaxRow(
  label: string,
  value: string,
  read: { cgst: number | null; sgst: number | null; igst: number | null; taxable: number | null },
): { label: string; value: string } {
  if (label.includes(' · ')) return { label, value };
  const m = /\b(CGST|SGST|UTGST|IGST)\b[^%\d]{0,12}\d{1,2}(?:\.\d{1,2})?\s*%/i.exec(label);
  if (!m) return { label, value };
  const head = (m[1] ?? '').toUpperCase();
  const tax = head === 'IGST' ? read.igst : head === 'CGST' ? read.cgst : read.sgst;
  const amounts = [...value.matchAll(/\d[\d,]*\.\d{2}/g)]
    .map((a) => parseAmount(a[0]))
    .filter((a): a is number => a !== null);
  if (amounts.length === 0 || (tax !== null && amounts.includes(tax))) return { label, value };
  const rupees = (p: number) => (p / 100).toFixed(2);
  // The value the tax is charged on (Tally prints it beside the rate): never shown as the tax.
  if (amounts.length === 1 && amounts[0] === read.taxable)
    return {
      label: `${label} · taxable value`,
      value: tax === null ? value : `${value} (tax ${rupees(tax)})`,
    };
  if (tax === null) return { label, value };
  return { label: `${label} · not the tax read`, value: `${value} (${head} read: ${rupees(tax)})` };
}
