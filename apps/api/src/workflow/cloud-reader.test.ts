import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Block } from '@aws-sdk/client-textract';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imageOnlyStripPdf, TesseractOcr } from '@veyra/extractor';
import type { ApiInvoiceDetail } from '@veyra/shared';
import type { createApp } from '../app';
import { textractProvider } from '../app';
import * as t from '../db/schema';
import { readerProblem } from '../http/server';
import { DEMO_NOW } from '../test/harness';
import { createTestApp } from '../test/app';

/**
 * The cloud reader (AWS Textract) end to end, with a fake AWS client: scanned pages go to it, its
 * words go through the unchanged workflow, each page it read is recorded for cost, and when AWS
 * cannot be used the page is read on our own server instead. Made-up documents and keys only.
 */
const FAKE_KEY = ['AK', 'IA', 'FAKEKEYFORTESTS0'].join('');
const FAKE_SECRET = ['fake', 'secret', 'for', 'tests', 'only'].join('/');
const B01 = new URL('../../../../fixtures/documents/brewery/B01-clean.pdf', import.meta.url);

/** Stands in for AWS: Tesseract reads the image, and its words come back as Textract blocks. */
const tesseract = new TesseractOcr();
let down = false;
const sent: number[] = [];
const fakeAws = {
  send: async (command: { input: { Document?: { Bytes?: Uint8Array } } }) => {
    if (down) throw Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
    const png = command.input.Document?.Bytes ?? new Uint8Array();
    sent.push(png.byteLength);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const [w, h] = [view.getUint32(16), view.getUint32(20)];
    const blocks: Block[] = [];
    (await tesseract.recognize(png)).forEach((line, i) => {
      const ids = line.words.map((_, j) => `w${i}.${j}`);
      blocks.push({ BlockType: 'LINE', Id: `l${i}`, Relationships: [{ Type: 'CHILD', Ids: ids }] });
      line.words.forEach((word, j) =>
        blocks.push({
          BlockType: 'WORD',
          Id: `w${i}.${j}`,
          Text: word.text,
          Confidence: word.conf,
          Geometry: {
            BoundingBox: {
              Left: word.x0 / w,
              Top: word.y0 / h,
              Width: (word.x1 - word.x0) / w,
              Height: (word.y1 - word.y0) / h,
            },
          },
        }),
      );
    });
    return { Blocks: blocks };
  },
  destroy: () => undefined,
};

type App = Awaited<ReturnType<typeof createApp>>;
let app: App;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'veyra-cloud-reader-'));
  app = await createTestApp({
    dataDir: dir,
    demo: true,
    demoBusiness: 'brewery',
    allowFixtureExtractor: false,
    nodeEnv: 'test',
    clock: () => DEMO_NOW,
    cloudOcr: {
      region: 'ap-south-1',
      accessKeyId: FAKE_KEY,
      secretAccessKey: FAKE_SECRET,
      client: fakeAws as never,
    },
  });
  app.runner.stop();
});
afterAll(async () => {
  await app.close();
  await tesseract.close();
  rmSync(dir, { recursive: true, force: true });
});

const usageOf = async (invoiceId: string) =>
  app.veyra.db.select().from(t.processingUsage).where(eq(t.processingUsage.invoiceId, invoiceId));

describe('the cloud reader for scans (AWS Textract)', () => {
  it('a PDF with its own text is never sent to AWS', async () => {
    sent.length = 0;
    const { invoiceId } = await app.veyra.upload({
      filename: 'B01-clean.pdf',
      bytes: new Uint8Array(readFileSync(B01)),
    });
    await app.runner.drain();
    expect(sent).toEqual([]);
    expect((await usageOf(invoiceId))[0]).toMatchObject({ aiModel: null, aiCalls: 0 });
  });

  it('a scan is read by AWS, checked as usual, and each page AWS read is recorded', async () => {
    await app.server.inject({ method: 'POST', url: '/api/v1/dev/reset', payload: { erp: 'demo' } });
    app.runner.stop();
    sent.length = 0;
    const bytes = await imageOnlyStripPdf(new Uint8Array(readFileSync(B01)), 1);
    const { invoiceId } = await app.veyra.upload({ filename: 'scan.pdf', bytes });
    await app.runner.drain();
    expect(sent.length).toBeGreaterThanOrEqual(1);
    const inv = (
      await app.server.inject({ method: 'GET', url: `/api/v1/invoices/${invoiceId}` })
    ).json<ApiInvoiceDetail>();
    expect(inv.number).toBe('MMH/26-27/0412');
    const [usage] = await usageOf(invoiceId);
    expect(usage).toMatchObject({ aiModel: 'aws-textract', aiCalls: sent.length });
  }, 120_000);

  it('when AWS cannot be used, the scan is read on our own server and the trail says so', async () => {
    await app.server.inject({ method: 'POST', url: '/api/v1/dev/reset', payload: { erp: 'demo' } });
    app.runner.stop();
    down = true;
    try {
      const bytes = await imageOnlyStripPdf(new Uint8Array(readFileSync(B01)), 1);
      const { invoiceId } = await app.veyra.upload({ filename: 'scan.pdf', bytes });
      await app.runner.drain();
      const inv = (
        await app.server.inject({ method: 'GET', url: `/api/v1/invoices/${invoiceId}` })
      ).json<ApiInvoiceDetail>();
      expect(inv.number).toBe('MMH/26-27/0412');
      expect((await usageOf(invoiceId))[0]).toMatchObject({ aiModel: null, aiCalls: 0 });
      const audit = (
        await app.server.inject({ method: 'GET', url: `/api/v1/audit?invoiceId=${invoiceId}` })
      ).body;
      expect(audit).toContain("read on Veyrafy's own server");
    } finally {
      down = false;
    }
  }, 120_000);

  it('"test the reader" says in plain words whether AWS answers, and never shows the keys', async () => {
    const ok = await app.server.inject({ method: 'POST', url: '/api/v1/reader/check' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ configured: true, ok: true });
    down = true;
    try {
      const bad = await app.server.inject({ method: 'POST', url: '/api/v1/reader/check' });
      expect(bad.json()).toMatchObject({ configured: true, ok: false });
      expect(bad.json<{ plain: string }>().plain).toMatch(/AWS limit/);
      for (const body of [ok.body, bad.body]) {
        expect(body).not.toContain(FAKE_KEY);
        expect(body).not.toContain(FAKE_SECRET);
      }
    } finally {
      down = false;
    }
  });

  it('AWS problems are explained without jargon', () => {
    expect(readerProblem('UnrecognizedClientException: The security token is invalid')).toMatch(
      /AWS keys aren't accepted/,
    );
    expect(readerProblem('AccessDeniedException: not authorized')).toMatch(
      /textract:DetectDocumentText/,
    );
    expect(readerProblem('The cloud reader did not answer in time.')).toMatch(
      /couldn't be reached/,
    );
  });

  it('prospects are told it is AWS in Mumbai', () => {
    expect(textractProvider('ap-south-1')).toBe('Amazon Web Services (Textract, Mumbai)');
  });
});
