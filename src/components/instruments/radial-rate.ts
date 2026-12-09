import type { TelemetryFrame } from "@/physics/telemetry";

/**
 * Rate for the vertical-speed tape.
 * Terminal frames already carry the radial rate. Everywhere else, flight-path
 * angle gives the same outward rate: positive while altitude is increasing.
 * Inertial velocity.y is not used. Far downrange it is not vertical.
 */
export function radialRateMps(frame: TelemetryFrame): number {
  if (frame.radialMps !== undefined) return frame.radialMps;
  return frame.speedMps * Math.sin((frame.flightPathDeg * Math.PI) / 180);
}
