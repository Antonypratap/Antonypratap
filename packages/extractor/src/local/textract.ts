import { createRequire } from 'node:module';
import {
  DetectDocumentTextCommand,
  TextractClient,
  type Block,
  type TextractClientConfig,
} from '@aws-sdk/client-textract';
import { ExtractorError } from '../extractor';
import { encodePng, type Gray } from './image';
import type { OcrEngine, OcrLine, OcrMeter, OcrWord } from './ocr';

/** Textract's limit for an image sent in the request itself (synchronous DetectDocumentText). */
export const TEXTRACT_MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/** The pixel size of a PNG, from its header. */
function pngSize(png: Uint8Array): { width: number; height: number } {
  if (png.length < 24 || png[0] !== 0x89 || png[1] !== 0x50)
    throw new ExtractorError('OCR_FAILED', 'The page image is not a PNG.');
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/**
 * Textract's LINE blocks as OCR lines, each word in image pixels. Textract gives boxes as fractions
 * of the page; they are scaled to the image so everything after OCR works as with Tesseract.
 */
export function linesOf(blocks: readonly Block[], width: number, height: number): OcrLine[] {
  const byId = new Map(blocks.filter((b) => b.Id).map((b) => [b.Id as string, b]));
  const word = (b: Block): OcrWord | null => {
    const box = b.Geometry?.BoundingBox;
    const text = b.Text?.trim();
    if (!box || !text) return null;
    const x0 = Math.round((box.Left ?? 0) * width);
    const y0 = Math.round((box.Top ?? 0) * height);
    return {
      text,
      x0,
      y0,
      x1: Math.round(((box.Left ?? 0) + (box.Width ?? 0)) * width),
      y1: Math.round(((box.Top ?? 0) + (box.Height ?? 0)) * height),
      conf: Math.max(0, Math.min(100, b.Confidence ?? 0)),
    };
  };
  const lines: OcrLine[] = [];
  for (const b of blocks) {
    if (b.BlockType !== 'LINE') continue;
    const ids = (b.Relationships ?? [])
      .filter((r) => r.Type === 'CHILD')
      .flatMap((r) => r.Ids ?? []);
    const words = ids
      .map((id) => byId.get(id))
      .filter((w): w is Block => w?.BlockType === 'WORD')
      .map(word)
      .filter((w): w is OcrWord => w !== null);
    if (words.length) lines.push({ words });
  }
  return lines;
}

export interface TextractOptions {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Tests only: a client that answers without AWS. */
  client?: Pick<TextractClient, 'send' | 'destroy'>;
}

/**
 * AWS Textract (DetectDocumentText) as the OCR engine for scanned pages and photos. Only page
 * images go to AWS, one request per image, in the region configured (Mumbai for Indian clients);
 * PDFs with a text layer never leave Veyrafy's server. AWS's answer is only words and where they
 * are: every value is still parsed and checked by Veyrafy as for Tesseract.
 *
 * Each request is counted on the document's meter (Textract bills per page image).
 */
export class TextractOcr implements OcrEngine {
  readonly name = 'textract';
  readonly version: string;
  readonly region: string;
  readonly #client: Pick<TextractClient, 'send' | 'destroy'>;

  constructor(options: TextractOptions) {
    const require = createRequire(import.meta.url);
    this.version = (
      require('@aws-sdk/client-textract/package.json') as { version: string }
    ).version;
    this.region = options.region;
    const config: TextractClientConfig = {
      region: options.region,
      credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
      maxAttempts: 2,
    };
    this.#client = options.client ?? new TextractClient(config);
  }

  async recognize(png: Uint8Array, meter?: OcrMeter): Promise<OcrLine[]> {
    if (png.byteLength > TEXTRACT_MAX_BYTES)
      throw new ExtractorError('OCR_FAILED', 'The page image is too large for the cloud reader.');
    const { width, height } = pngSize(png);
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      const out = await this.#client.send(
        new DetectDocumentTextCommand({ Document: { Bytes: png } }),
        { abortSignal: abort.signal },
      );
      // Counted once AWS has answered: a request that failed or timed out is not billed.
      if (meter) meter.cloudCalls += 1;
      return linesOf(out.Blocks ?? [], width, height);
    } catch (error) {
      throw new ExtractorError(
        'OCR_FAILED',
        abort.signal.aborted
          ? 'The cloud reader did not answer in time.'
          : `The cloud reader could not read a page: ${awsReason(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Whether Textract answers right now with these credentials: one blank 64×64 image (no
   * document of anyone's). Billed as one page.
   */
  async test(): Promise<{ ok: boolean; ms: number; reason: string | null }> {
    const blank: Gray = { width: 64, height: 64, data: new Uint8Array(64 * 64).fill(255) };
    const started = Date.now();
    try {
      await this.recognize(encodePng(blank));
      return { ok: true, ms: Date.now() - started, reason: null };
    } catch (error) {
      return {
        ok: false,
        ms: Date.now() - started,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async close(): Promise<void> {
    this.#client.destroy();
  }
}

/** The AWS error name and message, never the credentials (the SDK does not include them). */
function awsReason(error: unknown): string {
  if (error && typeof error === 'object') {
    const e = error as { name?: string; message?: string };
    return [e.name, e.message].filter(Boolean).join(': ').slice(0, 300) || 'unknown error';
  }
  return String(error).slice(0, 300);
}

/**
 * Reads with the primary engine (the cloud reader) and, when it cannot be used for a page, reads
 * that page with the fallback (Tesseract on Veyrafy's own server). Never throws away a reading
 * because the cloud is down; each fallback is counted on the document's meter.
 */
export class FallbackOcr implements OcrEngine {
  readonly name: string;
  readonly version: string;

  constructor(
    readonly primary: OcrEngine,
    readonly fallback: OcrEngine,
  ) {
    this.name = primary.name;
    this.version = primary.version;
  }

  async recognize(png: Uint8Array, meter?: OcrMeter): Promise<OcrLine[]> {
    try {
      return await this.primary.recognize(png, meter);
    } catch {
      if (meter) meter.fallbacks += 1;
      return this.fallback.recognize(png, meter);
    }
  }

  async warmUp(): Promise<void> {
    await this.fallback.warmUp?.();
  }

  async close(): Promise<void> {
    await Promise.all([this.primary.close(), this.fallback.close()]);
  }
}
