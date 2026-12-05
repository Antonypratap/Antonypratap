import { useId, useState, type CSSProperties } from 'react';
import { ButtonLink, Container } from '../../design-system';
import styles from './CostCalculator.module.css';

/**
 * What manual invoice checking costs, from the visitor's own numbers. Everything is worked out in
 * the browser from the four inputs; nothing is sent anywhere. The time reduction is the visitor's
 * assumption, never a measured Veyrafy result, and the page says so next to it and under the
 * results.
 */

export interface CostInputs {
  invoicesPerMonth: number;
  minutesPerInvoice: number;
  costPerHour: number;
  reductionPercent: number;
}

export interface CostEstimate {
  /** Hours a month spent checking invoices today. */
  currentHours: number;
  /** Hours a month that the assumed reduction would release. */
  hoursReleased: number;
  /** The value of those hours at the hourly cost, in rupees (unrounded). */
  monthlyValue: number;
}

/**
 * current hours = invoices × minutes ÷ 60; released = current × reduction %; value = released ×
 * hourly cost. Worked from the inputs directly, so nothing rounded is multiplied again.
 */
export function estimateCost(i: CostInputs): CostEstimate {
  const minutes = i.invoicesPerMonth * i.minutesPerInvoice;
  return {
    currentHours: minutes / 60,
    hoursReleased: (minutes * i.reductionPercent) / 6000,
    monthlyValue: (minutes * i.reductionPercent * i.costPerHour) / 6000,
  };
}

const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});
const count = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const hoursFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });

/** Whole rupees, Indian grouping: ₹1,25,000. */
export const formatRupees = (n: number): string => rupees.format(Math.round(n));
/** Hours to one decimal at most, Indian grouping: 1,250 or 2.5. */
export const formatHours = (n: number): string => hoursFormat.format(n);

export const DEFAULT_INPUTS: CostInputs = {
  invoicesPerMonth: 500,
  minutesPerInvoice: 12,
  costPerHour: 400,
  reductionPercent: 50,
};

interface SliderSpec {
  key: keyof CostInputs;
  label: string;
  min: number;
  max: number;
  step: number;
  /** The value as shown (and as read out by a screen reader). */
  show: (v: number) => string;
  spoken: (v: number) => string;
  note?: string;
}

const SLIDERS: SliderSpec[] = [
  {
    key: 'invoicesPerMonth',
    label: 'Invoices processed per month',
    min: 50,
    max: 5000,
    step: 50,
    show: (v) => count.format(v),
    spoken: (v) => `${count.format(v)} invoices a month`,
  },
  {
    key: 'minutesPerInvoice',
    label: 'Average manual checking time per invoice',
    min: 3,
    max: 60,
    step: 1,
    show: (v) => `${v} min`,
    spoken: (v) => `${v} minutes per invoice`,
  },
  {
    key: 'costPerHour',
    label: 'Finance staff cost per hour',
    min: 100,
    max: 1500,
    step: 50,
    show: (v) => formatRupees(v),
    spoken: (v) => `${formatRupees(v)} per hour`,
  },
  {
    key: 'reductionPercent',
    label: 'Potential time reduction',
    min: 10,
    max: 80,
    step: 5,
    show: (v) => `${v}%`,
    spoken: (v) => `${v} percent, your assumption`,
    note: 'Your assumption, not a measured Veyrafy result.',
  },
];

function Slider({
  spec,
  value,
  onChange,
}: {
  spec: SliderSpec;
  value: number;
  onChange: (v: number) => void;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const fill = ((value - spec.min) / (spec.max - spec.min)) * 100;
  return (
    <div className={styles.control}>
      <div className={styles.controlHead}>
        <label htmlFor={id} className={styles.label}>
          {spec.label}
        </label>
        <span className={styles.value} aria-hidden="true">
          {spec.show(value)}
        </span>
      </div>
      <input
        id={id}
        className={styles.range}
        type="range"
        min={spec.min}
        max={spec.max}
        step={spec.step}
        value={value}
        aria-valuetext={spec.spoken(value)}
        aria-describedby={spec.note ? noteId : undefined}
        style={{ '--fill': `${fill}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
      <div className={styles.scale} aria-hidden="true">
        <span>{spec.show(spec.min)}</span>
        <span>{spec.show(spec.max)}</span>
      </div>
      {spec.note && (
        <p id={noteId} className={styles.note}>
          {spec.note}
        </p>
      )}
    </div>
  );
}

export function CostCalculator() {
  const [inputs, setInputs] = useState<CostInputs>(DEFAULT_INPUTS);
  const r = estimateCost(inputs);
  return (
    <section id="cost-calculator" className={styles.section} aria-labelledby="cost-title">
      <Container>
        <div className={styles.head}>
          <p className={styles.eyebrow}>The cost of manual verification</p>
          <h2 id="cost-title" className={styles.title}>
            What is invoice processing really costing your business?
          </h2>
          <p className={styles.lede}>
            Calculate the time your finance team spends checking supplier invoices and explore the
            potential value of reducing manual verification work with Veyrafy.
          </p>
        </div>

        <div className={styles.calculator}>
          <form
            className={styles.inputs}
            aria-label="Your numbers"
            onSubmit={(e) => e.preventDefault()}
          >
            {SLIDERS.map((spec) => (
              <Slider
                key={spec.key}
                spec={spec}
                value={inputs[spec.key]}
                onChange={(v) => setInputs((prev) => ({ ...prev, [spec.key]: v }))}
              />
            ))}
          </form>

          <div className={styles.results}>
            <h3 className={styles.resultsTitle}>Your estimate</h3>
            <dl className={styles.figures}>
              <div className={styles.figure}>
                <dt>Current monthly checking time</dt>
                <dd>
                  {formatHours(r.currentHours)} <span className={styles.unit}>hours</span>
                </dd>
              </div>
              <div className={styles.figure}>
                <dt>
                  Potential hours released{' '}
                  <span className={styles.assumption}>
                    at your assumed {inputs.reductionPercent}% reduction
                  </span>
                </dt>
                <dd>
                  {formatHours(r.hoursReleased)} <span className={styles.unit}>hours</span>
                </dd>
              </div>
              <div className={styles.focal}>
                <dt>Estimated monthly labour capacity value</dt>
                <dd>
                  {formatRupees(r.monthlyValue)}
                  <span className={styles.per}> a month</span>
                </dd>
              </div>
            </dl>
            <div className={styles.disclaimers}>
              <p>
                These figures are illustrative estimates based on your inputs. Actual time savings
                depend on invoice complexity, existing processes and verification requirements.
                Labour capacity value is not necessarily a direct cash saving. Actual results should
                be established through a Veyrafy pilot.
              </p>
              <p>
                The time reduction is the percentage you choose above. It is not a measured or
                guaranteed Veyrafy result.
              </p>
            </div>
          </div>
        </div>

        <div className={styles.cta}>
          <div className={styles.ctaCopy}>
            <h3 className={styles.ctaTitle}>
              Want to see what Veyrafy could identify in your invoices?
            </h3>
            <p className={styles.ctaText}>
              Test Veyrafy against a sample of your supplier invoices and discover discrepancies
              that deserve attention.
            </p>
          </div>
          <ButtonLink href="#/request-access" size="lg" arrow>
            Book a Demo
          </ButtonLink>
        </div>
      </Container>
    </section>
  );
}
