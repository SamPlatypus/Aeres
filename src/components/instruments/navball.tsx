import { useId } from "react";
import { clsx } from "clsx";
import { GIMBAL_LIMIT_RAD } from "@/physics/attitude-controller";
import { QuaternionD } from "@/physics/quaternion";
import type { TelemetryFrame } from "@/physics/telemetry";
import { Vector3d } from "@/physics/vector3d";

/**
 * Attitude director. The fixed reticle is the body +Y nose.
 * Looking along the nose: screen right is body +Z, screen up is body +X.
 * Up is the stamped local radial, or inertial +Y when that is absent.
 * Pitch 0 on that axis is zenith — sky fills the disk and the horizon sits on the lower rim.
 */

export interface NavballProps {
  frame: TelemetryFrame;
  size?: number;
  className?: string;
}

const PITCH_MARKS = [-90, -80, -70, -60, -50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50, 60, 70, 80, 90] as const;

/** Bezel travel used to show the ±gimbal stop. The nozzle stop itself stays ±5°. */
const GIMBAL_ARC_RAD = (38 * Math.PI) / 180;

interface MarkerPlacement {
  x: number;
  y: number;
  aft: boolean;
  /** Exactly on the tail. No rim direction to draw. */
  hidden: boolean;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampUnit(value: number): number {
  return clamp(value, -1, 1);
}

/** Shared precision so Node and the browser emit the same SVG attributes. */
function snap(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function referenceUp(frame: TelemetryFrame): Vector3d {
  const x = frame.localUpX ?? 0;
  const y = frame.localUpY ?? 1;
  const z = frame.localUpZ ?? 0;
  const mag = Math.hypot(x, y, z);
  if (!(mag > 0)) return Vector3d.up;
  return new Vector3d(x / mag, y / mag, z / mag);
}

function attitudeOf(frame: TelemetryFrame): QuaternionD {
  const q = new QuaternionD(frame.quaternionX, frame.quaternionY, frame.quaternionZ, frame.quaternionW);
  const mag = q.magnitude;
  if (!(mag > 0)) return QuaternionD.identity;
  return q.scale(1 / mag);
}

/** Inertial up expressed in the body frame. */
function upInBody(frame: TelemetryFrame): Vector3d {
  return attitudeOf(frame).conjugate.rotate(referenceUp(frame));
}

function pitchLabel(deg: number): string {
  if (deg === 0) return "0";
  if (deg > 0) return `+${deg}`;
  return `${deg}`;
}

function formatSigned(deg: number, digits: number): string {
  if (!Number.isFinite(deg)) return "—";
  const text = Math.abs(deg).toFixed(digits);
  if (Number(text) === 0) return text;
  if (deg > 0) return `+${text}`;
  return `-${text}`;
}

/**
 * Orthographic-free angular map of a body-frame direction onto the forward ball.
 * +X is screen up, +Z is screen right. Aft directions with a transverse component sit on the rim.
 */
function placeMarker(ux: number, uy: number, uz: number, radius: number): MarkerPlacement {
  const transverse = Math.hypot(ux, uz);
  if (!(transverse > 1e-6)) {
    if (uy >= 0) return { x: 0, y: 0, aft: false, hidden: false };
    return { x: 0, y: 0, aft: true, hidden: true };
  }
  const dirX = uz / transverse;
  const dirY = -ux / transverse;
  if (uy <= 0) {
    const rim = radius * 0.92;
    return { x: snap(dirX * rim), y: snap(dirY * rim), aft: true, hidden: false };
  }
  const gamma = Math.atan2(transverse, uy);
  const rho = (gamma / (Math.PI / 2)) * radius;
  return { x: snap(dirX * rho), y: snap(dirY * rho), aft: false, hidden: false };
}

function clockOffset(hour: number, radius: number): { x: number; y: number } {
  const angle = (hour / 12) * Math.PI * 2;
  return { x: snap(Math.sin(angle) * radius), y: snap(-Math.cos(angle) * radius) };
}

function ProgradeGlyph({ x, y, radius, aft }: { x: number; y: number; radius: number; aft: boolean }) {
  const wings = [12, 4, 8];
  return (
    <g
      transform={`translate(${x} ${y})`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      opacity={aft ? 0.35 : 1}
      strokeDasharray={aft ? "3 2" : undefined}
    >
      <circle r={radius} />
      {wings.map((hour) => {
        const inner = clockOffset(hour, radius);
        const outer = clockOffset(hour, radius * 1.85);
        return <line key={hour} x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} />;
      })}
    </g>
  );
}

function RetrogradeGlyph({ x, y, radius, aft }: { x: number; y: number; radius: number; aft: boolean }) {
  const arm = radius * 0.62;
  return (
    <g
      transform={`translate(${x} ${y})`}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      opacity={aft ? 0.35 : 1}
      strokeDasharray={aft ? "3 2" : undefined}
    >
      <circle r={radius} />
      <line x1={-arm} y1={-arm} x2={arm} y2={arm} />
      <line x1={-arm} y1={arm} x2={arm} y2={-arm} />
    </g>
  );
}

function gimbalPoint(angle: number, radius: number): { x: number; y: number } {
  return { x: snap(Math.cos(angle) * radius), y: snap(Math.sin(angle) * radius) };
}

export function Navball({ frame, size = 260, className }: NavballProps) {
  const clipId = `navball-${useId().replace(/:/g, "")}`;
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.34;
  const pxPerDeg = radius / 90;

  const up = upInBody(frame);
  const elevationDeg = (Math.asin(clampUnit(up.y)) * 180) / Math.PI;
  const lateral = up.x * up.x + up.z * up.z;
  const rollDeg = lateral > 1e-8 ? (Math.atan2(up.z, up.x) * 180) / Math.PI : 0;
  const elevationPx = elevationDeg * pxPerDeg;

  const alpha = frame.angleOfAttackRad;
  const progradeBody = { x: Math.sin(alpha), y: Math.cos(alpha), z: 0 };
  const markersReady = Number.isFinite(alpha);
  const prograde = markersReady ? placeMarker(progradeBody.x, progradeBody.y, progradeBody.z, radius) : null;
  const retrograde = markersReady ? placeMarker(-progradeBody.x, -progradeBody.y, -progradeBody.z, radius) : null;
  const progradeForward = markersReady && Math.abs(alpha) < Math.PI / 2;

  const stop = GIMBAL_LIMIT_RAD > 0 ? GIMBAL_LIMIT_RAD : (5 * Math.PI) / 180;
  const gimbal = Number.isFinite(frame.gimbalRad) ? frame.gimbalRad : 0;
  const visual = (clamp(gimbal, -stop, stop) / stop) * GIMBAL_ARC_RAD;
  const gimbalRadius = snap(radius + size * 0.045);
  const arcStart = Math.PI / 2 - GIMBAL_ARC_RAD;
  const arcEnd = Math.PI / 2 + GIMBAL_ARC_RAD;
  const pipAngle = Math.PI / 2 + visual;
  const arcFrom = gimbalPoint(arcStart, gimbalRadius);
  const arcTo = gimbalPoint(arcEnd, gimbalRadius);
  const pip = gimbalPoint(pipAngle, gimbalRadius);
  const zeroTick = gimbalPoint(Math.PI / 2, gimbalRadius);

  const label = `Attitude director. Nose ${formatSigned(elevationDeg, 1)} degrees above the horizon, roll ${formatSigned(rollDeg, 1)} degrees, gimbal ${formatSigned((gimbal * 180) / Math.PI, 2)} degrees.`;

  const reticle = radius * 0.07;
  const wing = radius * 0.28;

  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label}
      className={clsx("mx-auto block h-auto max-w-full", className)}
      style={{ width: `min(100%, ${size}px)` }}
    >
      <title>{label}</title>
      <defs>
        <clipPath id={clipId}>
          <circle cx={cx} cy={cy} r={radius} />
        </clipPath>
      </defs>

      <text
        x={cx}
        y={size * 0.07}
        textAnchor="middle"
        className="fill-muted font-mono"
        fontSize={size * 0.042}
      >
        {`EL ${formatSigned(elevationDeg, 1)}°`}
      </text>

      <g clipPath={`url(#${clipId})`}>
        <circle cx={cx} cy={cy} r={radius} className="text-sky" fill="currentColor" />
        <g transform={`translate(${cx} ${cy}) rotate(${snap(rollDeg)})`}>
          <g transform={`translate(0 ${snap(elevationPx)})`}>
            {elevationDeg < 89.4 ? (
              <>
                <rect x={-radius * 3} y={0} width={radius * 6} height={radius * 4} className="text-ground" fill="currentColor" />
                <line
                  x1={-radius * 1.6}
                  y1={0}
                  x2={radius * 1.6}
                  y2={0}
                  className="text-fg"
                  stroke="currentColor"
                  strokeWidth={2}
                />
              </>
            ) : null}
            {PITCH_MARKS.map((mark) => {
              if (Math.abs(mark) >= 90) return null;
              const offsetDeg = elevationDeg - mark;
              if (Math.abs(offsetDeg) > 86) return null;
              const y = snap(-mark * pxPerDeg);
              const half = Math.abs(mark) % 30 === 0 ? radius * 0.34 : radius * 0.22;
              const gap = radius * 0.1;
              const dashed = mark < 0;
              const showLabel = Math.abs(offsetDeg) < 74;
              return (
                <g key={mark}>
                  <line
                    x1={-half}
                    y1={y}
                    x2={-gap}
                    y2={y}
                    className={dashed ? "text-muted" : "text-fg"}
                    stroke="currentColor"
                    strokeWidth={1.25}
                    strokeDasharray={dashed ? "4 3" : undefined}
                  />
                  <line
                    x1={gap}
                    y1={y}
                    x2={half}
                    y2={y}
                    className={dashed ? "text-muted" : "text-fg"}
                    stroke="currentColor"
                    strokeWidth={1.25}
                    strokeDasharray={dashed ? "4 3" : undefined}
                  />
                  {showLabel ? (
                    <>
                      <PitchReadout x={-(half + radius * 0.04)} y={y} anchor="end" size={size} text={pitchLabel(mark)} />
                      <PitchReadout x={half + radius * 0.04} y={y} anchor="start" size={size} text={pitchLabel(mark)} />
                    </>
                  ) : null}
                </g>
              );
            })}
          </g>
        </g>
        <g transform={`translate(${cx} ${cy})`}>
          {prograde && !prograde.hidden ? (
            <g className="text-nominal">
              <ProgradeGlyph x={prograde.x} y={prograde.y} radius={radius * 0.075} aft={!progradeForward || prograde.aft} />
            </g>
          ) : null}
          {retrograde && !retrograde.hidden ? (
            <g className="text-primary">
              <RetrogradeGlyph x={retrograde.x} y={retrograde.y} radius={radius * 0.075} aft={progradeForward || retrograde.aft} />
            </g>
          ) : null}
        </g>
      </g>

      <circle cx={cx} cy={cy} r={radius} fill="none" className="text-border" stroke="currentColor" strokeWidth={2} />

      <g transform={`translate(${cx} ${cy})`} fill="none" className="text-muted" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round">
        <path d={`M ${arcFrom.x} ${arcFrom.y} A ${gimbalRadius} ${gimbalRadius} 0 0 1 ${arcTo.x} ${arcTo.y}`} />
        <line x1={zeroTick.x} y1={zeroTick.y} x2={zeroTick.x} y2={zeroTick.y + size * 0.02} />
      </g>
      <circle cx={cx + pip.x} cy={cy + pip.y} r={size * 0.016} className="text-primary" fill="currentColor" />
      <text
        x={cx}
        y={size - size * 0.025}
        textAnchor="middle"
        className="fill-muted font-mono"
        fontSize={size * 0.04}
      >
        {`δ ${formatSigned((gimbal * 180) / Math.PI, 2)}°`}
      </text>

      <g
        transform={`translate(${cx} ${cy})`}
        fill="none"
        className="text-primary"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
      >
        <circle r={reticle} />
        <line x1={-wing} y1={0} x2={-reticle * 1.8} y2={0} />
        <line x1={reticle * 1.8} y1={0} x2={wing} y2={0} />
        <line x1={-wing} y1={0} x2={-wing} y2={reticle * 0.9} />
        <line x1={wing} y1={0} x2={wing} y2={reticle * 0.9} />
        <line x1={0} y1={-wing * 0.55} x2={0} y2={-reticle * 1.7} />
      </g>
    </svg>
  );
}

function PitchReadout({
  x,
  y,
  anchor,
  size,
  text,
}: {
  x: number;
  y: number;
  anchor: "start" | "end";
  size: number;
  text: string;
}) {
  return (
    <text
      x={x}
      y={y}
      textAnchor={anchor}
      dominantBaseline="middle"
      className="fill-fg stroke-bg font-mono"
      strokeWidth={Math.max(1, size * 0.006)}
      paintOrder="stroke"
      fontSize={size * 0.042}
    >
      {text}
    </text>
  );
}
