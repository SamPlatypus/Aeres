import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BELLYFLOP_BROADSIDE_CDA_M2,
  BELLYFLOP_NOSE_CDA_M2,
  DRY_MASS_KG,
  POWERED_LANDING_ENTRY_PROPELLANT_KG,
} from "./constants.ts";
import { bellyFlopDragAreaM2 } from "./belly-flop.ts";
import { QuaternionD } from "./quaternion.ts";
import { runMarsTerminalLanding, type SimulationReport } from "./simulation-harness.ts";
import { DEFAULT_TERMINAL_SEQUENCE } from "./terminal-sequence.ts";
import type { TelemetryFrame } from "./telemetry.ts";
import { Vector3d } from "./vector3d.ts";

const ENTRY_50T = {
  altitudeM: 125_000,
  speedMps: 6_000,
  flightPathDeg: -12,
  propellantKg: 50_000,
};

const BELLY_ENTRY = {
  altitudeM: 125_000,
  speedMps: 6_000,
  flightPathDeg: -12,
  propellantKg: POWERED_LANDING_ENTRY_PROPELLANT_KG,
};

const BELLY = {
  ...DEFAULT_TERMINAL_SEQUENCE,
  guidanceMode: "Powered" as const,
  entryAttitude: "BellyFlop" as const,
};

function phaseOrder(samples: TelemetryFrame[]): string[] {
  const phases: string[] = [];
  for (const sample of samples) {
    const phase = sample.sequencePhase ?? "";
    if (phases[phases.length - 1] !== phase) phases.push(phase);
  }
  return phases;
}

function frameKey(frame: TelemetryFrame): string {
  return [
    frame.timeS,
    frame.positionX,
    frame.positionY,
    frame.positionZ,
    frame.speedMps,
    frame.propellantKg,
    frame.thrustN,
    frame.sequencePhase ?? "",
    frame.quaternionW,
    frame.quaternionX,
    frame.quaternionY,
    frame.quaternionZ,
    frame.commandedThrottle ?? "",
  ].join(",");
}

function fingerprint(report: SimulationReport): string {
  return report.frames.map(frameKey).join("\n");
}

describe("belly-flop entry", () => {
  it("keeps Powered and Proportional identical to the pre-belly law when belly-flop is off", () => {
    const open = runMarsTerminalLanding(false, 1, { ...DEFAULT_TERMINAL_SEQUENCE, guidanceMode: "Powered" }, ENTRY_50T);
    const openImpact = open.terminal?.impact;
    assert.ok(openImpact);
    assert.equal(openImpact.verticalMps, -185.9503311351574);
    assert.equal(openImpact.horizontalMps, 3156.0563278695836);
    assert.equal(open.endTimeS, 245.42282395467836);
    assert.equal(open.terminal?.powered?.gateOpenTimeS, 4.58);
    assert.equal(open.terminal?.powered?.landingBurnTimeS, 4.58);
    assert.equal(open.terminal?.powered?.predictionCount, 0);
    assert.ok(Math.abs(open.finalMassKg - DRY_MASS_KG) < 1e-6);

    const locked = runMarsTerminalLanding(false, 1, {
      ...DEFAULT_TERMINAL_SEQUENCE,
      guidanceMode: "Powered",
      flipControllerEnabled: false,
    }, ENTRY_50T);
    const lockedImpact = locked.terminal?.impact;
    assert.ok(lockedImpact);
    assert.equal(lockedImpact.verticalMps, -187.74523557709443);
    assert.equal(lockedImpact.horizontalMps, 2215.42551046985);
    assert.equal(locked.endTimeS, 482.9302699992164);
    assert.equal(locked.samples.some((sample) => sample.sequencePhase === "LandingBurn"), false);
    assert.equal(locked.samples.some((sample) => sample.thrustN > 1), false);
    assert.ok(Math.abs(locked.finalMassKg - (DRY_MASS_KG + ENTRY_50T.propellantKg)) < 1e-6);

    const proportional = runMarsTerminalLanding(false, 1, { ...DEFAULT_TERMINAL_SEQUENCE, guidanceMode: "Proportional" });
    const proportionalImpact = proportional.terminal?.impact;
    assert.ok(proportionalImpact);
    assert.equal(proportionalImpact.horizontalMps, 940.9694419447745);
    assert.equal(proportionalImpact.verticalMps, -324.801978311882);
  });

  it("uses CdA 30 nose-on and 270 broadside, and holds the coast within 0.5° of 90°", () => {
    assert.ok(Math.abs(BELLYFLOP_NOSE_CDA_M2 - 30) <= 1e-9);
    assert.ok(Math.abs(BELLYFLOP_BROADSIDE_CDA_M2 - 270) <= 1e-9);
    const along = new Vector3d(0, 100, 0);
    assert.ok(Math.abs(bellyFlopDragAreaM2(QuaternionD.identity, along) - 30) <= 1e-9);
    const broadside = QuaternionD.fromAxisAngle(new Vector3d(0, 0, 1), Math.PI / 2);
    assert.ok(Math.abs(bellyFlopDragAreaM2(broadside, along) - 270) <= 1e-9);

    const report = runMarsTerminalLanding(false, 1, BELLY, BELLY_ENTRY);
    const limit = (0.5 * Math.PI) / 180;
    const coast = report.frames.filter((frame) => frame.sequencePhase === "Coast" && frame.impactFlag !== "nominal" && frame.impactFlag !== "RUD");
    assert.ok(coast.length > 10);
    for (const frame of coast) {
      assert.ok(Math.abs(Math.abs(frame.angleOfAttackRad) - Math.PI / 2) <= limit);
    }
  });

  it("ignites the chosen preset below 30 km", () => {
    const report = runMarsTerminalLanding(false, 1, BELLY, BELLY_ENTRY);
    const altitude = report.terminal?.powered?.ignitionAltitudeM;
    assert.ok(altitude !== null && altitude !== undefined);
    assert.ok(altitude > 0 && altitude < 30_000);
  });

  it("lands the chosen preset inside the gate with propellant left and the flip before thrust", () => {
    const report = runMarsTerminalLanding(false, 1, BELLY, BELLY_ENTRY);
    const impact = report.terminal?.impact;
    const stats = report.terminal?.powered;
    assert.ok(impact);
    assert.ok(stats);
    assert.equal(impact.flag, "nominal");
    assert.ok(Math.abs(impact.verticalMps) <= 2);
    assert.ok(impact.horizontalMps <= 0.5);
    const left = report.finalMassKg - DRY_MASS_KG;
    assert.ok(left / POWERED_LANDING_ENTRY_PROPELLANT_KG >= 0.1);
    assert.deepEqual(phaseOrder(report.samples), ["Coast", "Flip", "LandingBurn", "Complete"]);
    assert.ok(stats.gateOpenTimeS !== null && stats.landingBurnTimeS !== null);
    assert.ok(stats.gateOpenTimeS <= stats.landingBurnTimeS);
    const landing = report.samples.filter((sample) => sample.sequencePhase === "LandingBurn" && sample.thrustN > 0);
    assert.ok(landing.length > 0);
    for (const sample of landing) assert.ok(sample.timeS >= (stats.gateOpenTimeS ?? 0));
  });

  it("stays a genuine RUD when the belly-flop flip is locked", () => {
    const report = runMarsTerminalLanding(false, 1, { ...BELLY, flipControllerEnabled: false }, BELLY_ENTRY);
    const impact = report.terminal?.impact;
    assert.ok(impact);
    assert.equal(impact.flag, "RUD");
    assert.ok(Math.abs(impact.verticalMps) > 2 || impact.horizontalMps > 0.5);
    assert.equal(report.samples.some((sample) => sample.sequencePhase === "LandingBurn"), false);
    assert.equal(report.samples.some((sample) => sample.thrustN > 1), false);
  });

  it("ends a 25 t belly-flop entry in a RUD", () => {
    const report = runMarsTerminalLanding(false, 1, BELLY, { ...BELLY_ENTRY, propellantKg: 25_000 });
    const impact = report.terminal?.impact;
    assert.ok(impact);
    assert.equal(impact.flag, "RUD");
    assert.ok(Math.abs(impact.verticalMps) > 2 || impact.horizontalMps > 0.5);
  });

  it("repeats the chosen preset frame for frame", () => {
    const first = runMarsTerminalLanding(false, 1, BELLY, BELLY_ENTRY);
    const second = runMarsTerminalLanding(false, 1, BELLY, BELLY_ENTRY);
    assert.equal(first.frames.length, second.frames.length);
    assert.equal(fingerprint(first), fingerprint(second));
    assert.equal(first.terminal?.powered?.predictionCount, second.terminal?.powered?.predictionCount);
  });
});
