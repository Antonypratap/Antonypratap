/**
 * Reads one document with Tesseract and with AWS Textract and prints, field by field, where the two
 * readings differ (plus the pages AWS billed). For deciding whether Textract is worth its cost on a
 * kind of document. Nothing is saved: the document is read in memory and only the comparison is
 * printed, so run it on test documents or on your own machine.
 *
 *   AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… npx tsx packages/extractor/src/cli/ocr-compare.ts file.pdf
 *
 * VEYRA_TEXTRACT_REGION picks the region (default ap-south-1, Mumbai).
 */
import { readFileSync } from 'node:fs';
import type { ExtractionResult } from '@veyra/shared';
import { LocalDocumentExtractor, sniffDocument } from '../local/local-extractor';
import { TesseractOcr } from '../local/ocr';
import { TextractOcr } from '../local/textract';

const file = process.argv[2];
const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
if (!file || !accessKeyId || !secretAccessKey) {
  console.error(
    'Usage: AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… tsx ocr-compare.ts <invoice.pdf|png|jpg>',
  );
  process.exit(2);
}
const bytes = new Uint8Array(readFileSync(file));
const mime = sniffDocument(bytes);
if (!mime) {
  console.error('Not a PDF, PNG or JPEG.');
  process.exit(2);
}

const read = async (extractor: LocalDocumentExtractor): Promise<ExtractionResult> => {
  try {
    return await extractor.extractBytes(bytes, mime);
  } finally {
    await extractor.close();
  }
};
const local = await read(new LocalDocumentExtractor({ ocr: new TesseractOcr() }));
const cloud = await read(
  new LocalDocumentExtractor({
    ocr: new TextractOcr({
      region: process.env.VEYRA_TEXTRACT_REGION ?? 'ap-south-1',
      accessKeyId,
      secretAccessKey,
    }),
  }),
);

const show = (v: unknown) => (v === null || v === undefined ? '—' : String(v));
let differences = 0;
for (const key of Object.keys(local.header) as (keyof ExtractionResult['header'])[]) {
  const a = local.header[key].value;
  const b = cloud.header[key].value;
  if (a === b) continue;
  differences += 1;
  console.log(`${key.padEnd(16)} tesseract: ${show(a).padEnd(30)} textract: ${show(b)}`);
}
console.log(
  `lines            tesseract: ${String(local.lines.length).padEnd(30)} textract: ${cloud.lines.length}`,
);
console.log(
  `\n${differences} header field(s) differ. Pages billed by AWS: ${cloud.diagnostics?.ai?.calls ?? 0}.`,
);
