import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gimbalCommandRad } from "./attitude-controller.ts";
import { DRY_MASS_KG, MAX_VACUUM_THRUST_N, MARS_RADIUS_M } from "./constants.ts";
import { bodyThrustDirection } from "./cylinder-inertia.ts";
import { QuaternionD } from "./quaternion.ts";
import { runMarsTerminalLanding } from "./simulation-harness.ts";
import { DEFAULT_TERMINAL_SEQUENCE, TerminalSequence } from "./terminal-sequence.ts";
import type { TelemetryFrame } from "./telemetry.ts";
import { Vector3d } from "./vector3d.ts";

const ENTRY_50T = {
  altitudeM: 125_000,
  speedMps: 6_000,
  flightPathDeg: -12,
  propellantKg: 50_000,
};

function phaseOrder(samples: TelemetryFrame[]): string[] {
  const phases: string[] = [];
  for (const sample of samples) {
    const phase = sample.sequencePhase ?? "";
    if (phases[phases.length - 1] !== phase) phases.push(phase);
  }
  return phases;
}

describe("powered landing", () => {
  it("keeps a locked flip on the 50 t entry as a genuine high-speed RUD", () => {
    const report = runMarsTerminalLanding(false, 1, {
      ...DEFAULT_TERMINAL_SEQUENCE,
      guidanceMode: "Powered",
      flipControllerEnabled: false,
    }, ENTRY_50T);
    const impact = report.terminal?.impact;
    assert.ok(impact);
    assert.equal(impact.flag, "RUD");
    assert.ok(Math.abs(impact.verticalMps) > 2);
    assert.ok(impact.horizontalMps > 0.5);
    assert.equal(report.samples.some((sample) => sample.sequencePhase === "LandingBurn"), false);
    assert.equal(report.samples.some((sample) => sample.thrustN > 1), false);
    assert.ok(Math.abs(report.finalMassKg - (DRY_MASS_KG + ENTRY_50T.propellantKg)) < 1e-6);
  });

  it("ends the default 50 t powered entry in a real RUD", () => {
    const report = runMarsTerminalLanding(false, 1, {
      ...DEFAULT_TERMINAL_SEQUENCE,
      guidanceMode: "Powered",
    }, ENTRY_50T);
    const impact = report.terminal?.impact;
    assert.ok(impact);
    assert.equal(impact.flag, "RUD");
    assert.ok(Math.abs(impact.verticalMps) > 2 || impact.horizontalMps > 0.5);
    assert.deepEqual(phaseOrder(report.samples), ["Coast", "Flip", "LandingBurn", "Complete"]);
    const stats = report.terminal?.powered;
    assert.ok(stats);
    assert.ok(stats.gateOpenTimeS !== null && stats.landingBurnTimeS !== null);
    assert.ok(stats.gateOpenTimeS <= stats.landingBurnTimeS);
    const landing = report.samples.filter((sample) => sample.sequencePhase === "LandingBurn" && sample.thrustN > 0);
    assert.ok(landing.length > 0);
    for (const sample of landing) assert.ok(sample.timeS >= (stats.gateOpenTimeS ?? 0));
  });

  it("points landing thrust along the gimbaled body axis", () => {
    const position = new Vector3d(0, MARS_RADIUS_M + 200, 0);
    const velocity = new Vector3d(0, -15, 0);
    const attitude = QuaternionD.fromAxisAngle(new Vector3d(0, 0, 1), 0.04);
    const omegaZ = 0.02;
    const sequence = new TerminalSequence({ ...DEFAULT_TERMINAL_SEQUENCE, guidanceMode: "Powered" });
    const context = { massKg: 200_000, maxThrustN: MAX_VACUUM_THRUST_N, gravityMps2: 3.7 };
    sequence.command(0, position, velocity, 80_000, 200, attitude, omegaZ, context);
    const burn = sequence.command(0.02, position, velocity, 80_000, 200, attitude, omegaZ, context);
    assert.equal(burn.phase, "LandingBurn");
    assert.equal(burn.guidanceMode, "Powered");
    assert.ok(burn.aimTargetRad !== undefined);
    const delta = gimbalCommandRad(attitude, omegaZ, burn.aimTargetRad);
    const expected = attitude.rotate(bodyThrustDirection(delta));
    assert.ok(Math.abs(burn.direction.x - expected.x) <= 1e-12);
    assert.ok(Math.abs(burn.direction.y - expected.y) <= 1e-12);
    assert.ok(Math.abs(burn.direction.z - expected.z) <= 1e-12);
  });

  it("keeps throttle inside [0, 1] and altitude non-negative before impact", () => {
    const report = runMarsTerminalLanding(false, 1, {
      ...DEFAULT_TERMINAL_SEQUENCE,
      guidanceMode: "Powered",
    }, ENTRY_50T);
    const stats = report.terminal?.powered;
    assert.ok(stats);
    assert.ok(stats.throttleMin >= 0);
    assert.ok(stats.throttleMax <= 1);
    for (const sample of report.samples) {
      if (sample.commandedThrottle !== undefined) {
        assert.ok(sample.commandedThrottle >= 0 && sample.commandedThrottle <= 1);
      }
      assert.ok(sample.thrustN >= -1e-6);
      assert.ok(sample.thrustN <= MAX_VACUUM_THRUST_N + 1e-6);
    }
    for (const frame of report.frames) {
      if (frame.impactFlag === "nominal" || frame.impactFlag === "RUD") continue;
      assert.ok(frame.altitudeM >= -1e-6);
    }
  });
});
