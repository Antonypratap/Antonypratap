import { ExtractionResultSchema, type ExtractionResult } from '@veyra/shared';
import { ExtractorError, inputBytes, type Extractor, type ExtractorInput } from '../extractor';
import { decodeImage, encodePng, removeRules, type Gray } from './image';
import { skewNote, straighten } from './deskew';
import { secondLook } from './second-look';
import { rotationNote, uprightGray } from './orientation';
import { wordsToSegments, type PageText } from './layout';
import { newOcrMeter, TesseractOcr, type OcrEngine } from './ocr';
import { parseInvoice } from './parse';

export interface LocalExtractorOptions {
  /**
   * Defaults to Tesseract (tesseract.js). AWS Textract (behind a Tesseract fallback) when
   * configured. Tests may pass a fake engine.
   */
  ocr?: OcrEngine;
}

/** What the file is, from its bytes: never from its name or a client-supplied MIME type. */
export function sniffDocument(
  bytes: Uint8Array,
): 'application/pdf' | 'image/png' | 'image/jpeg' | null {
  const b = (i: number) => bytes[i] ?? -1;
  if (b(0) === 0x25 && b(1) === 0x50 && b(2) === 0x44 && b(3) === 0x46 && b(4) === 0x2d)
    return 'application/pdf';
  if (
    b(0) === 0x89 &&
    b(1) === 0x50 &&
    b(2) === 0x4e &&
    b(3) === 0x47 &&
    b(4) === 0x0d &&
    b(5) === 0x0a
  )
    return 'image/png';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  return null;
}

/**
 * The real, local document extractor (Phase 3D). Free and offline:
 *
 * - PDF with a text layer → the text is read exactly (`pdf_text`).
 * - Scanned PDF pages, PNG and JPEG → OCR after removing table rules: Tesseract on Veyrafy's own
 *   server, or AWS Textract when configured (with Tesseract as its fallback). Either way only the
 *   words and their positions come back; Veyrafy parses and checks every value itself.
 *
 * The result is a proposal. The workflow validates it with `ExtractionResultSchema`, and the
 * deterministic core decides what is usable; nothing here matches, creates or approves anything.
 */
export class LocalDocumentExtractor implements Extractor {
  readonly id = 'local_ocr' as const;
  readonly version = '1';
  readonly #ocr: OcrEngine;

  constructor(options: LocalExtractorOptions = {}) {
    this.#ocr = options.ocr ?? new TesseractOcr();
  }

  async isAvailable(): Promise<{ ok: true }> {
    return { ok: true };
  }

  /**
   * Loads the PDF reader (and, with `ocr`, starts the OCR engine) ahead of the first document,
   * so the first invoice after a start is not a second slower (Phase 7, docs/PERFORMANCE.md).
   * Reads nothing and changes nothing about how documents are read.
   */
  async warmUp(options: { ocr: boolean }): Promise<void> {
    const [{ loadPdfJs, pageRenderingAvailable, pdfDecodersAvailable }, { renderPdf }] =
      await Promise.all([import('./pdf'), import('../fixture/document')]);
    // Scanned PDFs need pdf.js's image decoders; a missing install must be loud at start-up, not
    // a scan that silently reads as blank.
    if (!pdfDecodersAvailable())
      throw new ExtractorError('OCR_UNAVAILABLE', 'The PDF image decoders are not installed.');
    // A page without a usable text layer is drawn as an image to be read: that needs the canvas.
    if (!(await pageRenderingAvailable()))
      throw new ExtractorError('OCR_UNAVAILABLE', 'The PDF page renderer is not installed.');
    await Promise.all([loadPdfJs(), options.ocr ? this.#ocr.warmUp?.() : undefined]);
    // One tiny generated text PDF (no document of anyone's): pdf.js sets up its worker and
    // compiles its hot paths on the first document it reads. The result is discarded.
    await this.extractBytes(renderPdf(['TAX INVOICE', 'Warm-up']), 'application/pdf').catch(
      () => undefined,
    );
  }

  async extract(input: ExtractorInput): Promise<ExtractionResult> {
    const bytes = await inputBytes(input);
    const mime = sniffDocument(bytes);
    if (!mime || mime !== input.mime)
      throw new ExtractorError(
        'UNSUPPORTED_MIME',
        'The file is not the PDF, PNG or JPEG it was stored as.',
      );
    return this.extractBytes(bytes, mime);
  }

  async extractBytes(
    bytes: Uint8Array,
    mime: 'application/pdf' | 'image/png' | 'image/jpeg',
  ): Promise<ExtractionResult> {
    let pages: PageText[];
    const warnings: string[] = [];
    let images = new Map<number, Gray>();
    const diagnostics: {
      readers: string[];
      textPages: number;
      imagePages: number;
      rendered: boolean;
      ai?: { model: string; calls: number; inputTokens: number; outputTokens: number };
    } = { readers: [this.id], textPages: 0, imagePages: 0, rendered: false };
    // One meter per document: the cloud reader's calls (billed per page image) and fallbacks.
    const meter = newOcrMeter();
    const engine = this.#ocr;
    const ocr: OcrEngine = {
      name: engine.name,
      version: engine.version,
      recognize: (png) => engine.recognize(png, meter),
      close: () => engine.close(),
    };
    if (mime === 'application/pdf') {
      const { readPdf } = await import('./pdf');
      const read = await readPdf(bytes, ocr);
      pages = read.pages;
      images = read.images;
      warnings.push(...read.warnings);
      diagnostics.textPages = read.diagnostics.textPages;
      diagnostics.imagePages = read.diagnostics.scanImagePages + read.diagnostics.renderedPages;
      diagnostics.rendered = read.diagnostics.renderedPages > 0;
    } else {
      const up = uprightGray(decodeImage(bytes, mime));
      if (up.rotation) warnings.push(rotationNote(1, up.rotation));
      const level = straighten(up.image);
      if (level.skewDeg) warnings.push(skewNote(1, level.skewDeg));
      const image = removeRules(level.image);
      images.set(1, image);
      const lines = await ocr.recognize(encodePng(image));
      pages = [{ page: 1, segments: wordsToSegments(lines, 1) }];
      warnings.push('Read by OCR.');
      diagnostics.imagePages = 1;
    }
    const parsed = parseInvoice(pages);
    warnings.push(...parsed.warnings);
    const looked = await secondLook(parsed.header, images, ocr);
    if (looked) warnings.push(looked);
    const { header, lines } = parsed;
    if (meter.cloudCalls > 0) {
      diagnostics.readers.push('textract');
      diagnostics.ai = {
        model: 'aws-textract',
        calls: meter.cloudCalls,
        inputTokens: 0,
        outputTokens: 0,
      };
    }
    if (meter.fallbacks > 0)
      warnings.push(
        `The cloud reader was unavailable for ${meter.fallbacks === 1 ? 'one image' : `${meter.fallbacks} images`}, so ${meter.fallbacks === 1 ? 'it was' : 'they were'} read on Veyrafy's own server instead.`,
      );
    return ExtractionResultSchema.parse({
      extractor: { id: this.id, version: `${this.version}+${this.#ocr.name}-${this.#ocr.version}` },
      header,
      lines,
      pages: pages.length,
      warnings,
      diagnostics,
    });
  }

  async close(): Promise<void> {
    await this.#ocr.close();
  }
}

/**
 * One page of an uploaded PDF drawn as a PNG, to show the original as it was uploaded (the same
 * drawing as for reading; nothing is read). Null when the PDF has no such page.
 */
export async function renderPdfPage(
  bytes: Uint8Array,
  page: number,
): Promise<{ png: Buffer; pages: number } | null> {
  const { renderPdfPagePng } = await import('./pdf');
  return renderPdfPagePng(bytes, page);
}
