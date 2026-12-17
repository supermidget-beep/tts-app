import { MinusIcon, PlusIcon } from "./Icons";

const STEP = 0.1;

interface Props {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}

// Rounded to one decimal so repeated presses land exactly on 0.9, 1.0,
// 1.1... instead of accumulating float error, and so a value set by the
// finer-grained slider snaps onto the 10% grid on the next press.
function stepBy(value: number, direction: 1 | -1, min: number, max: number): number {
  const next = Math.round((value + direction * STEP) * 10) / 10;
  return Math.min(max, Math.max(min, next));
}

export function Stepper({ id, label, value, min, max, onChange }: Props) {
  return (
    <div className="stepper">
      <div className="stepper-head">
        <label htmlFor={id}>{label}</label>
        <span className="stepper-value">{Math.round(value * 100)}%</span>
      </div>
      <div className="stepper-row">
        <button
          type="button"
          className="step-btn"
          onClick={() => onChange(stepBy(value, -1, min, max))}
          disabled={value <= min}
          aria-label={`${label} down 10%`}
        >
          <MinusIcon />
        </button>
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={0.05}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <button
          type="button"
          className="step-btn"
          onClick={() => onChange(stepBy(value, 1, min, max))}
          disabled={value >= max}
          aria-label={`${label} up 10%`}
        >
          <PlusIcon />
        </button>
      </div>
    </div>
  );
}
