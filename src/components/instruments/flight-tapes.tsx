import type { ReactNode } from "react";
import { clsx } from "clsx";
import type { TelemetryFrame } from "@/physics/telemetry";
import { radialRateMps } from "@/components/instruments/radial-rate";

export interface TapeProps {
  frame: TelemetryFrame;
  className?: string;
  /** Shorter ladder for the mobile split-view dock. */
  compact?: boolean;
}

export interface FlightTapesProps {
  frame: TelemetryFrame;
  children?: ReactNode;
  className?: string;
  compact?: boolean;
}

interface Tick {
  value: number;
  major: boolean;
}

const SPEED_HALF_MPS = 150;
const SPEED_MINOR_MPS = 10;
const SPEED_MAJOR_MPS = 50;

function tapeTopPercent(value: number, current: number, half: number): number {
  return (0.5 - (value - current) / (2 * half)) * 100;
}

function buildTicks(current: number, half: number, minor: number, major: number, minValue: number | null): Tick[] {
  if (!Number.isFinite(current) || !(half > 0) || !(minor > 0)) return [];
  const start = current - half;
  const end = current + half;
  const firstIndex = Math.ceil((start - 1e-8) / minor);
  const lastIndex = Math.floor((end + 1e-8) / minor);
  const stride = Math.round(major / minor);
  const ticks: Tick[] = [];
  for (let index = firstIndex; index <= lastIndex; index += 1) {
    const value = index * minor;
    if (minValue !== null && value < minValue - 1e-8) continue;
    ticks.push({ value, major: stride > 0 && index % stride === 0 });
  }
  return ticks;
}

function formatSpeed(speedMps: number): string {
  if (!Number.isFinite(speedMps)) return "————.—";
  const padded = Math.abs(speedMps).toFixed(1).padStart(6, "0");
  return speedMps < 0 ? `-${padded}` : padded;
}

function formatMach(mach: number): string {
  if (!Number.isFinite(mach)) return "M —";
  return `M ${mach.toFixed(2)}`;
}

function formatDynamicPressure(dynamicPressurePa: number): string {
  if (!Number.isFinite(dynamicPressurePa)) return "Q —";
  if (dynamicPressurePa >= 1000) return `Q ${(dynamicPressurePa / 1000).toFixed(1)} kPa`;
  return `Q ${dynamicPressurePa.toFixed(0)} Pa`;
}

function altitudeScale(altitudeM: number): { half: number; minor: number; major: number } {
  const abs = Math.abs(altitudeM);
  if (abs >= 100_000) return { half: 5_000, minor: 250, major: 1_000 };
  if (abs >= 50_000) return { half: 2_000, minor: 100, major: 500 };
  if (abs >= 10_000) return { half: 2_000, minor: 100, major: 500 };
  return { half: 200, minor: 10, major: 50 };
}

function formatAltitude(altitudeM: number): { text: string; unit: string } {
  if (!Number.isFinite(altitudeM)) return { text: "————", unit: "m" };
  if (altitudeM >= 10_000) {
    const km = altitudeM / 1000;
    return { text: km >= 100 ? km.toFixed(1) : km.toFixed(2), unit: "km" };
  }
  const sign = altitudeM < 0 ? "-" : "";
  return { text: `${sign}${Math.abs(altitudeM).toFixed(0).padStart(5, "0")}`, unit: "m" };
}

function formatAltitudeTick(value: number, high: boolean): string {
  if (!high) return Math.round(value).toString();
  const km = value / 1000;
  const tenths = Math.round(km * 10) / 10;
  if (Math.abs(tenths - Math.round(tenths)) < 1e-6) return Math.round(tenths).toString();
  return tenths.toFixed(1);
}

function vsiHalf(verticalMps: number): number {
  const abs = Math.abs(verticalMps);
  if (!Number.isFinite(abs) || abs <= 10) return 10;
  if (abs <= 50) return 50;
  if (abs <= 200) return 200;
  if (abs <= 1_000) return 1_000;
  return Math.ceil(abs / 1_000) * 1_000;
}

function formatVertical(verticalMps: number): string {
  if (!Number.isFinite(verticalMps)) return "—";
  const abs = Math.abs(verticalMps);
  const digits = abs >= 100 ? 0 : 1;
  const body = abs.toFixed(digits);
  if (verticalMps > 0) return `+${body}`;
  if (verticalMps < 0) return `-${body}`;
  return digits === 0 ? "0" : "0.0";
}

function Ladder({
  current,
  half,
  minor,
  major,
  minValue,
  formatLabel,
  side,
}: {
  current: number;
  half: number;
  minor: number;
  major: number;
  minValue: number | null;
  formatLabel: (value: number) => string;
  side: "left" | "right";
}) {
  const ticks = buildTicks(current, half, minor, major, minValue);
  return (
    <div className="absolute inset-0" aria-hidden="true">
      <div className="absolute inset-x-0 top-1/2 h-px bg-border" />
      {ticks.map((tick) => {
        const top = tapeTopPercent(tick.value, current, half);
        return (
          <div
            key={tick.value}
            className={clsx(
              "absolute flex -translate-y-1/2 items-center",
              side === "right" ? "right-0" : "left-0 flex-row-reverse",
            )}
            style={{ top: `${top}%` }}
          >
            {tick.major ? (
              <span className="px-1 font-mono text-xs tabular-nums text-muted">{formatLabel(tick.value)}</span>
            ) : null}
            <span className={tick.major ? "h-px w-3 bg-fg" : "h-px w-2 bg-muted"} />
          </div>
        );
      })}
    </div>
  );
}

function Readout({ value, unit }: { value: string; unit: string }) {
  return (
    <div className="pointer-events-none absolute inset-x-1 top-1/2 z-10 -translate-y-1/2 border border-primary bg-surface px-1 py-1 text-center">
      <div className="font-mono text-sm tabular-nums leading-none text-fg">{value}</div>
      <div className="mt-1 font-mono text-xs leading-none tracking-widest text-muted">{unit}</div>
    </div>
  );
}

export function SpeedTape({ frame, className, compact = false }: TapeProps) {
  const speed = frame.speedMps;
  const mach = formatMach(frame.mach);
  const pressure = formatDynamicPressure(frame.dynamicPressurePa);
  return (
    <section
      className={clsx(
        compact
          ? "flex h-36 w-20 shrink-0 flex-col overflow-hidden rounded-md border border-border bg-surface-2"
          : "flex h-64 w-28 shrink-0 flex-col overflow-hidden rounded-md border border-border bg-surface-2 sm:h-80 sm:w-32",
        className,
      )}
      aria-label={`Speed ${formatSpeed(speed)} meters per second. ${mach}. ${pressure}.`}
    >
      <header className="flex h-8 shrink-0 items-center px-2">
        <span className="text-xs tracking-widest text-muted uppercase">Speed</span>
      </header>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <Ladder
          current={speed}
          half={SPEED_HALF_MPS}
          minor={SPEED_MINOR_MPS}
          major={SPEED_MAJOR_MPS}
          minValue={0}
          side="right"
          formatLabel={(value) => Math.round(value).toString()}
        />
        <Readout value={formatSpeed(speed)} unit="m/s" />
      </div>
      <footer className="flex h-12 shrink-0 flex-col justify-center border-t border-border px-2 font-mono text-xs tabular-nums text-fg">
        <div>{mach}</div>
        <div className="text-muted">{pressure}</div>
      </footer>
    </section>
  );
}

function VerticalSpeed({ frame }: { frame: TelemetryFrame }) {
  const rate = radialRateMps(frame);
  const half = vsiHalf(rate);
  const nominal = frame.sequencePhase !== undefined && Number.isFinite(rate) && Math.abs(rate) <= 2;
  const hot = Number.isFinite(rate) && Math.abs(rate) > 2;
  const tone = nominal ? "text-nominal" : hot ? "text-primary" : "text-muted";
  const top = Number.isFinite(rate) ? Math.min(96, Math.max(4, tapeTopPercent(rate, 0, half))) : 50;
  const climbing = !Number.isFinite(rate) || rate >= 0;
  return (
    <div
      className={clsx("flex w-10 shrink-0 flex-col border-l", nominal ? "border-nominal" : "border-border")}
      aria-label={`Vertical speed ${formatVertical(rate)} meters per second${nominal ? ", nominal landing rate" : ""}.`}
    >
      <div className={clsx("grid h-5 place-items-center font-mono text-xs tabular-nums", climbing ? tone : "text-muted")}>
        {climbing ? formatVertical(rate) : ""}
      </div>
      <div className="relative min-h-0 flex-1" aria-hidden="true">
        <div className="absolute inset-x-1 top-1/2 h-px bg-muted" />
        <div className="absolute top-0 left-0 h-px w-2 -translate-y-1/2 bg-muted" />
        <div className="absolute bottom-0 left-0 h-px w-2 translate-y-1/2 bg-muted" />
        <div className={clsx("absolute right-0 -translate-y-1/2", tone)} style={{ top: `${top}%` }}>
          <svg viewBox="0 0 12 16" className="h-4 w-3" aria-hidden="true">
            <path d="M12 1 L1 8 L12 15" fill="none" stroke="currentColor" strokeWidth="2" />
          </svg>
        </div>
      </div>
      <div className={clsx("grid h-5 place-items-center font-mono text-xs tabular-nums", climbing ? "text-muted" : tone)}>
        {climbing ? "" : formatVertical(rate)}
      </div>
    </div>
  );
}

export function AltitudeTape({ frame, className, compact = false }: TapeProps) {
  const altitude = frame.altitudeM;
  const scale = altitudeScale(Number.isFinite(altitude) ? altitude : 0);
  const readout = formatAltitude(altitude);
  const high = readout.unit === "km";
  const rate = radialRateMps(frame);
  const nominal = frame.sequencePhase !== undefined && Number.isFinite(rate) && Math.abs(rate) <= 2;
  return (
    <section
      className={clsx(
        compact
          ? "flex h-36 w-24 shrink-0 flex-col overflow-hidden rounded-md border border-border bg-surface-2"
          : "flex h-64 w-36 shrink-0 flex-col overflow-hidden rounded-md border border-border bg-surface-2 sm:h-80 sm:w-40",
        className,
      )}
      aria-label={`Altitude ${readout.text} ${readout.unit}. Vertical speed ${formatVertical(rate)} meters per second.`}
    >
      <header className="flex h-8 shrink-0 items-center justify-between px-2">
        <span className="text-xs tracking-widest text-muted uppercase">Alt</span>
        <span className={clsx("font-mono text-xs", nominal ? "text-nominal" : "text-muted")}>{nominal ? "NOM" : "m/s"}</span>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1 overflow-hidden">
          <Ladder
            current={altitude}
            half={scale.half}
            minor={scale.minor}
            major={scale.major}
            minValue={null}
            side="left"
            formatLabel={(value) => formatAltitudeTick(value, high)}
          />
          <Readout value={readout.text} unit={readout.unit} />
        </div>
        <VerticalSpeed frame={frame} />
      </div>
      <footer className="flex h-12 shrink-0 items-center justify-between border-t border-border px-2 font-mono text-xs text-muted">
        <span>{high ? `±${scale.half / 1000} km` : `±${scale.half} m`}</span>
        <span className={nominal ? "text-nominal" : undefined}>{nominal ? "nominal" : "+Y"}</span>
      </footer>
    </section>
  );
}

export function FlightTapes({ frame, children, className, compact = false }: FlightTapesProps) {
  return (
    <div
      className={clsx(
        compact
          ? "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2"
          : "grid grid-cols-2 items-start gap-3 sm:grid-cols-3 sm:items-center",
        className,
      )}
    >
      <SpeedTape frame={frame} compact={compact} className={compact ? undefined : "justify-self-center sm:justify-self-start"} />
      <AltitudeTape frame={frame} compact={compact} className={compact ? "col-start-3" : "justify-self-center sm:col-start-3 sm:justify-self-end"} />
      {children ? (
        <div className={compact ? "col-start-2 row-start-1 min-w-0" : "col-span-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1"}>
          {children}
        </div>
      ) : null}
    </div>
  );
}
