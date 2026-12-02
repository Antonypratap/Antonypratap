import { readFileSync } from 'node:fs';
import type { Block } from '@aws-sdk/client-textract';
import { describe, expect, it } from 'vitest';
import { encodePng } from './image';
import { LocalDocumentExtractor } from './local-extractor';
import { newOcrMeter, TesseractOcr, type OcrEngine, type OcrLine } from './ocr';
import { FallbackOcr, linesOf, TEXTRACT_MAX_BYTES, TextractOcr } from './textract';

const DOCS = new URL('../../../../fixtures/documents/', import.meta.url);
// A made-up key in AWS's format, built at run time so the secrets scan never sees one in the repo.
const FAKE_KEY = ['AK', 'IA', 'FAKEKEYFORTESTS0'].join('');
const blankPng = (w = 100, h = 50) =>
  encodePng({ width: w, height: h, data: new Uint8Array(w * h).fill(255) });

const blocks: Block[] = [
  { BlockType: 'PAGE', Id: 'p' },
  {
    BlockType: 'LINE',
    Id: 'l1',
    Text: 'TAX INVOICE',
    Relationships: [{ Type: 'CHILD', Ids: ['w1', 'w2'] }],
  },
  {
    BlockType: 'WORD',
    Id: 'w1',
    Text: 'TAX',
    Confidence: 99.5,
    Geometry: { BoundingBox: { Left: 0.1, Top: 0.2, Width: 0.1, Height: 0.1 } },
  },
  {
    BlockType: 'WORD',
    Id: 'w2',
    Text: 'INVOICE',
    Confidence: 97,
    Geometry: { BoundingBox: { Left: 0.25, Top: 0.2, Width: 0.3, Height: 0.1 } },
  },
];

const fakeClient = (answer: () => Promise<{ Blocks?: Block[] }>) => {
  const sent: unknown[] = [];
  return {
    sent,
    client: {
      send: async (command: unknown) => {
        sent.push(command);
        return answer();
      },
      destroy: () => undefined,
    } as never,
  };
};

const textract = (answer: () => Promise<{ Blocks?: Block[] }>) => {
  const fake = fakeClient(answer);
  return {
    sent: fake.sent,
    ocr: new TextractOcr({
      region: 'ap-south-1',
      accessKeyId: FAKE_KEY,
      secretAccessKey: 'not-a-real-secret-for-tests-only',
      client: fake.client,
    }),
  };
};

describe('AWS Textract as the OCR engine', () => {
  it("Textract's lines become OCR words in image pixels", () => {
    expect(linesOf(blocks, 1000, 500)).toEqual([
      {
        words: [
          { text: 'TAX', x0: 100, y0: 100, x1: 200, y1: 150, conf: 99.5 },
          { text: 'INVOICE', x0: 250, y0: 100, x1: 550, y1: 150, conf: 97 },
        ],
      },
    ]);
  });

  it('each page image that AWS reads is counted once on the meter', async () => {
    const { ocr, sent } = textract(async () => ({ Blocks: blocks }));
    const meter = newOcrMeter();
    const lines = await ocr.recognize(blankPng(), meter);
    expect(lines[0]?.words.map((w) => w.text)).toEqual(['TAX', 'INVOICE']);
    expect(sent).toHaveLength(1);
    expect(meter).toEqual({ cloudCalls: 1, fallbacks: 0 });
  });

  it('a failed request is not counted, and the error never carries the key', async () => {
    const { ocr } = textract(async () => {
      throw Object.assign(new Error('The security token included in the request is invalid.'), {
        name: 'UnrecognizedClientException',
      });
    });
    const meter = newOcrMeter();
    const error = (await ocr.recognize(blankPng(), meter).catch((e: unknown) => e)) as Error;
    expect(error.message).toMatch(/UnrecognizedClientException/);
    expect(error.message).not.toContain(FAKE_KEY);
    expect(meter.cloudCalls).toBe(0);
  });

  it('an image over the 10 MB limit is never sent', async () => {
    const { ocr, sent } = textract(async () => ({ Blocks: blocks }));
    await expect(ocr.recognize(new Uint8Array(TEXTRACT_MAX_BYTES + 1))).rejects.toThrow(
      /too large/,
    );
    expect(sent).toHaveLength(0);
  });

  it('"test the reader" sends one blank image and reports how it went', async () => {
    const ok = textract(async () => ({ Blocks: [] }));
    expect(await ok.ocr.test()).toMatchObject({ ok: true, reason: null });
    expect(ok.sent).toHaveLength(1);
    const down = textract(async () => {
      throw Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
    });
    expect(await down.ocr.test()).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/Throttling/),
    });
  });
});

describe('the fallback when the cloud reader cannot be used', () => {
  const local: OcrEngine = {
    name: 'local',
    version: '1',
    recognize: async (): Promise<OcrLine[]> => [
      { words: [{ text: 'LOCAL', x0: 0, y0: 0, x1: 10, y1: 10, conf: 90 }] },
    ],
    close: async () => undefined,
  };

  it('reads with the cloud reader while it works', async () => {
    const { ocr } = textract(async () => ({ Blocks: blocks }));
    const meter = newOcrMeter();
    const lines = await new FallbackOcr(ocr, local).recognize(blankPng(), meter);
    expect(lines[0]?.words[0]?.text).toBe('TAX');
    expect(meter).toEqual({ cloudCalls: 1, fallbacks: 0 });
  });

  it('reads on our own server when it does not, and counts that', async () => {
    const { ocr } = textract(async () => {
      throw new Error('socket hang up');
    });
    const meter = newOcrMeter();
    const lines = await new FallbackOcr(ocr, local).recognize(blankPng(), meter);
    expect(lines[0]?.words[0]?.text).toBe('LOCAL');
    expect(meter).toEqual({ cloudCalls: 0, fallbacks: 1 });
  });
});

describe('a scanned invoice read with the cloud reader', () => {
  const photo = new Uint8Array(readFileSync(new URL('D04-photo.png', DOCS)));

  it('records the pages AWS read, for cost accounting', async () => {
    const tesseract = new TesseractOcr();
    // Stands in for Textract: Tesseract's words, counted as cloud calls.
    const cloud: OcrEngine = {
      name: 'textract',
      version: 'test',
      recognize: async (png, meter) => {
        const lines = await tesseract.recognize(png);
        if (meter) meter.cloudCalls += 1;
        return lines;
      },
      close: () => tesseract.close(),
    };
    const extractor = new LocalDocumentExtractor({ ocr: cloud });
    try {
      const r = await extractor.extractBytes(photo, 'image/png');
      expect(r.diagnostics?.readers).toEqual(['local_ocr', 'textract']);
      expect(r.diagnostics?.ai?.model).toBe('aws-textract');
      expect(r.diagnostics?.ai?.calls).toBeGreaterThanOrEqual(1);
      expect(r.extractor.version).toMatch(/\+textract-test$/);
    } finally {
      await extractor.close();
    }
  }, 120_000);

  it('says so when it had to read on our own server instead', async () => {
    const { ocr } = textract(async () => {
      throw new Error('socket hang up');
    });
    const extractor = new LocalDocumentExtractor({ ocr: new FallbackOcr(ocr, new TesseractOcr()) });
    try {
      const r = await extractor.extractBytes(photo, 'image/png');
      expect(r.diagnostics?.ai).toBeUndefined();
      expect(r.warnings.join(' ')).toMatch(/cloud reader was unavailable/);
      expect(r.header.totalPaise.value).not.toBeNull();
    } finally {
      await extractor.close();
    }
  }, 120_000);
});
