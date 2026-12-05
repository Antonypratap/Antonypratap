import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HomePage } from '../HomePage';
import {
  CostCalculator,
  DEFAULT_INPUTS,
  estimateCost,
  formatHours,
  formatRupees,
  type CostInputs,
} from './CostCalculator';

const at = (over: Partial<CostInputs>) => estimateCost({ ...DEFAULT_INPUTS, ...over });

describe('cost calculator: the arithmetic', () => {
  it('defaults: 500 invoices × 12 min = 100 h; 50% releases 50 h; at ₹400/h that is ₹20,000', () => {
    expect(estimateCost(DEFAULT_INPUTS)).toEqual({
      currentHours: 100,
      hoursReleased: 50,
      monthlyValue: 20_000,
    });
  });

  it('every input changes the result, in proportion', () => {
    expect(at({ invoicesPerMonth: 1000 }).monthlyValue).toBe(40_000);
    expect(at({ minutesPerInvoice: 6 }).currentHours).toBe(50);
    expect(at({ costPerHour: 800 }).monthlyValue).toBe(40_000);
    expect(at({ reductionPercent: 25 }).hoursReleased).toBe(25);
    expect(at({ reductionPercent: 25 }).currentHours).toBe(100);
  });

  it('the limits: the largest and the smallest inputs', () => {
    expect(
      estimateCost({
        invoicesPerMonth: 5000,
        minutesPerInvoice: 60,
        costPerHour: 1500,
        reductionPercent: 80,
      }),
    ).toEqual({ currentHours: 5000, hoursReleased: 4000, monthlyValue: 6_000_000 });
    expect(
      estimateCost({
        invoicesPerMonth: 50,
        minutesPerInvoice: 3,
        costPerHour: 100,
        reductionPercent: 10,
      }),
    ).toEqual({ currentHours: 2.5, hoursReleased: 0.25, monthlyValue: 25 });
  });

  it('the value is worked from the inputs, not from rounded hours', () => {
    // 50 × 7 min = 5.833… h; 15% = 0.875 h; × ₹150 = ₹131.25, shown as ₹131.
    const r = estimateCost({
      invoicesPerMonth: 50,
      minutesPerInvoice: 7,
      costPerHour: 150,
      reductionPercent: 15,
    });
    expect(r.monthlyValue).toBeCloseTo(131.25, 10);
    expect(formatHours(r.currentHours)).toBe('5.8');
    expect(formatHours(r.hoursReleased)).toBe('0.9');
    expect(formatRupees(r.monthlyValue)).toBe('₹131');
  });
});

describe('cost calculator: Indian number formatting', () => {
  it('rupees are whole, with lakh and crore grouping', () => {
    expect(formatRupees(400)).toBe('₹400');
    expect(formatRupees(20_000)).toBe('₹20,000');
    expect(formatRupees(125_000)).toBe('₹1,25,000');
    expect(formatRupees(6_000_000)).toBe('₹60,00,000');
    expect(formatRupees(10_000_000)).toBe('₹1,00,00,000');
    expect(formatRupees(1499.5)).toBe('₹1,500');
  });

  it('hours keep at most one decimal, with Indian grouping', () => {
    expect(formatHours(100)).toBe('100');
    expect(formatHours(2.5)).toBe('2.5');
    expect(formatHours(1250)).toBe('1,250');
    expect(formatHours(125_000)).toBe('1,25,000');
  });
});

describe('cost calculator: what the page says', () => {
  const html = renderToStaticMarkup(createElement(CostCalculator));
  const text = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, ' ');

  it('the agreed copy, and the default results', () => {
    expect(text).toContain('The cost of manual verification');
    expect(text).toContain('What is invoice processing really costing your business?');
    expect(text).toContain('100 hours');
    expect(text).toContain('50 hours');
    expect(text).toContain('₹20,000 a month');
  });

  it('four keyboard-operable sliders, each with a label and the agreed range', () => {
    const ranges = [...html.matchAll(/<input[^>]*type="range"[^>]*>/g)].map((m) => m[0]);
    expect(ranges).toHaveLength(4);
    const attrs = ranges.map((r) => ({
      min: /min="(\d+)"/.exec(r)?.[1],
      max: /max="(\d+)"/.exec(r)?.[1],
      step: /step="(\d+)"/.exec(r)?.[1],
      value: /value="(\d+)"/.exec(r)?.[1],
    }));
    expect(attrs).toEqual([
      { min: '50', max: '5000', step: '50', value: '500' },
      { min: '3', max: '60', step: '1', value: '12' },
      { min: '100', max: '1500', step: '50', value: '400' },
      { min: '10', max: '80', step: '5', value: '50' },
    ]);
    for (const r of ranges) {
      const id = /id="([^"]+)"/.exec(r)?.[1];
      expect(html).toContain(`for="${id}"`);
      expect(r).toMatch(/aria-valuetext="[^"]+"/);
    }
  });

  it('the time reduction is marked as the visitor’s assumption, and the disclaimer is shown', () => {
    expect(text).toContain('Your assumption, not a measured Veyrafy result.');
    expect(text).toContain('at your assumed 50% reduction');
    expect(text).toContain(
      'These figures are illustrative estimates based on your inputs. Actual time savings depend on invoice complexity, existing processes and verification requirements. Labour capacity value is not necessarily a direct cash saving. Actual results should be established through a Veyrafy pilot.',
    );
    expect(text).not.toMatch(/guarantee(s|d)? (you|savings)|will save/i);
  });

  it('the next step is Book a Demo, to the existing address', () => {
    expect(text).toContain('Want to see what Veyrafy could identify in your invoices?');
    expect(html).toMatch(/<a[^>]*href="#\/request-access"[^>]*>[\s\S]*?Book a Demo/);
    expect(html).not.toContain('challenge');
  });
});

describe('homepage order', () => {
  it('the calculator sits right after Outcome and before Control; every other section is unchanged', () => {
    const html = renderToStaticMarkup(createElement(HomePage));
    const sections = [...html.matchAll(/<section[^>]*aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
    expect(sections).toEqual([
      'hero-title',
      'real-problem-title',
      'why-now-title',
      'how-title',
      'outcome-title',
      'cost-title',
      'control-title',
      'industries-title',
      'india-title',
      'trust-title',
      'faq-title',
      'cta-title',
    ]);
  });
});
