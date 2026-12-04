/**
 * The real-invoice validation exercise (docs/EVALUATION.md). Reads every invoice in a folder the
 * way the Verify API does, compares what was read with the answer key a person wrote, and writes
 * a report. Everything happens in memory: nothing is stored, sent or logged anywhere else.
 *
 *   npm run evaluate -w @veyra/api -- <folder> [--out report.md] [--show-values]
 *                                             [--threshold 90] [--ocr tesseract|textract]
 *
 * The folder holds one sub-folder per invoice, each with:
 *   invoice.pdf | invoice.png | invoice.jpg   the invoice exactly as received
 *   grn.json                                  the GRN record as the ERP exports it
 *   truth.json                                the answer key (what is printed; expected outcome)
 *
 * Real invoices must stay outside the repository: a folder inside it is refused (only the
 * synthetic sample in fixtures/evaluation is allowed).
 */
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FallbackOcr,
  LocalDocumentExtractor,
  sniffDocument,
  TesseractOcr,
  TextractOcr,
} from '@veyra/extractor';
import { ExtractionResultSchema } from '@veyra/shared';
import { normalizeReceipt, ReceiptFileSchema, receiptComparison } from '../workflow/erp-receipts';
import { fieldsFromExtraction, invoiceSideFrom } from '../workflow/invoice-side';
import { verificationOutcome } from '../verify/result';
import {
  outcomeResult,
  report,
  scoreReading,
  TruthSchema,
  type CaseResult,
} from '../evaluation/score';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const folderArg = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!folderArg) {
  console.error(
    'Usage: npm run evaluate -w @veyra/api -- <folder> [--out report.md] [--show-values] [--threshold 90] [--ocr tesseract|textract]',
  );
  process.exit(2);
}

const repo = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../..'));
const folder = realpathSync(resolve(folderArg));
const inRepo = !relative(repo, folder).startsWith('..');
if (inRepo && !relative(join(repo, 'fixtures', 'evaluation'), folder).match(/^(?!\.\.)/)) {
  console.error(
    'Refused: real invoices must stay outside the repository. Put the folder somewhere else.',
  );
  process.exit(2);
}

const thresholdBp = Math.round(Number(flag('threshold') ?? '90') * 100);
if (!Number.isInteger(thresholdBp) || thresholdBp < 5000 || thresholdBp > 9900) {
  console.error('--threshold is a percentage between 50 and 99.');
  process.exit(2);
}
const ocrName = flag('ocr') ?? 'tesseract';
const tesseract = new TesseractOcr();
let ocr: TesseractOcr | FallbackOcr = tesseract;
if (ocrName === 'textract') {
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) {
    console.error('--ocr textract needs AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.');
    process.exit(2);
  }
  const region = process.env.VEYRA_TEXTRACT_REGION ?? 'ap-south-1';
  ocr = new FallbackOcr(new TextractOcr({ region, accessKeyId, secretAccessKey }), tesseract);
} else if (ocrName !== 'tesseract') {
  console.error('--ocr is tesseract or textract.');
  process.exit(2);
}
const extractor = new LocalDocumentExtractor({ ocr });

const cases: CaseResult[] = [];
const dirs = readdirSync(folder, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
if (dirs.length === 0) {
  console.error('No invoice folders found (one sub-folder per invoice).');
  process.exit(2);
}

try {
  for (const id of dirs) {
    const dir = join(folder, id);
    const file = ['invoice.pdf', 'invoice.png', 'invoice.jpg', 'invoice.jpeg']
      .map((f) => join(dir, f))
      .find((f) => existsSync(f));
    const base = { id, fields: [], pages: 0, ms: 0 };
    let truth;
    try {
      truth = TruthSchema.parse(JSON.parse(readFileSync(join(dir, 'truth.json'), 'utf8')));
    } catch (e) {
      console.error(`${id}: truth.json is missing or not in the expected form — skipped.`);
      if (e instanceof Error) console.error(`  ${e.message.split('\n')[0]}`);
      continue;
    }
    try {
      if (!file) throw new Error('no invoice.pdf, invoice.png or invoice.jpg');
      const grn = ReceiptFileSchema.parse(JSON.parse(readFileSync(join(dir, 'grn.json'), 'utf8')));
      const first = grn.data[0];
      if (!first || grn.data.length !== 1) throw new Error('grn.json must hold exactly one record');
      const bytes = new Uint8Array(readFileSync(file));
      const mime = sniffDocument(bytes);
      if (!mime) throw new Error('the invoice file is not a PDF, PNG or JPEG');
      const started = Date.now();
      const reading = ExtractionResultSchema.parse(await extractor.extractBytes(bytes, mime));
      const ms = Date.now() - started;
      // Exactly the Verify API's path from here (verify/service.ts).
      const inv = invoiceSideFrom(
        fieldsFromExtraction(reading),
        reading.lines.map((l) => l.lineNo),
        reading.otherFields ?? [],
        thresholdBp,
      );
      const { rows, totalDeltaPaise } = receiptComparison(inv, normalizeReceipt(first));
      const outcome = verificationOutcome(rows, inv, totalDeltaPaise);
      cases.push({
        ...base,
        expected: truth.expected,
        got: outcome.status,
        outcome: outcomeResult(truth.expected, outcome.status),
        error: null,
        fields: scoreReading(reading, truth, thresholdBp),
        pages: reading.pages,
        ms,
      });
      console.error(`${id}: ${outcome.status} (expected ${truth.expected})`);
    } catch (e) {
      const why = e instanceof Error ? e.message.split('\n')[0] : String(e);
      cases.push({
        ...base,
        expected: truth.expected,
        got: null,
        outcome: 'error',
        error: why ?? 'error',
      });
      console.error(`${id}: could not be evaluated: ${why}`);
    }
  }
} finally {
  await extractor.close();
}

const text = report(cases, {
  showValues: args.includes('--show-values'),
  reader: ocrName === 'textract' ? 'AWS Textract (Tesseract fallback)' : 'Tesseract',
  thresholdBp,
});
// The synthetic sample inside the repository prints its report; nothing is written there.
const out = flag('out') ?? (inRepo ? null : join(folder, 'report.md'));
if (out) {
  writeFileSync(out, text);
  console.error(`\nReport written to ${out}`);
} else process.stdout.write(text);
