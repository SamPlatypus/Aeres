import {
  POWERED_BELLY_RADIAL_KP,
  POWERED_BELLY_HORIZONTAL_KP,
  POWERED_FLIP_DURATION_S,
  POWERED_HEFF_FLOOR_M,
  POWERED_HORIZONTAL_KD,
  POWERED_HORIZONTAL_KP,
  POWERED_IGNITION_MARGIN_M,
  POWERED_LOOKAHEAD_MARGIN_M,
  POWERED_LOW_SPEED_MPS,
  POWERED_MAX_TILT_RAD,
  POWERED_PLAN_THROTTLE,
  POWERED_RADIAL_KD,
  POWERED_RADIAL_KP,
  POWERED_TERMINAL_ALTITUDE_M,
  POWERED_TOUCHDOWN_RADIAL_MPS,
  TERMINAL_EARLY_ALTITUDE_M,
  TERMINAL_EARLY_THROTTLE,
  TERMINAL_FLIP_DURATION_S,
  TERMINAL_FLIP_THROTTLE,
  TERMINAL_LANDING_THROTTLE,
  TERMINAL_MAX_HORIZONTAL_FRACTION,
  TERMINAL_NOMINAL_HORIZONTAL_MPS,
  TERMINAL_NOMINAL_VERTICAL_MPS,
  TERMINAL_PROPORTIONAL_GAIN,
  TERMINAL_PROPORTIONAL_VREF_MPS,
  TERMINAL_TRIGGER_ALTITUDE_M,
} from "./constants.ts";
import { horizontalSpeedMps } from "./pitch-program.ts";
import type { TelemetryFrame } from "./telemetry.ts";
import { GIMBAL_LIMIT_RAD, gimbalCommandRad, pitchAngleRad, pitchErrorRad, verticalPitchErrorRad, verticalTargetRad } from "./attitude-controller.ts";
import { bodyThrustDirection } from "./cylinder-inertia.ts";
import { QuaternionD } from "./quaternion.ts";
import type { VehicleState } from "./vehicle-state.ts";
import { Vector3d } from "./vector3d.ts";

export type TerminalPhase = "Coast" | "Flip" | "LandingBurn" | "Complete";

/**
 * Powered terminal sequence. The flip holds 60% thrust along body +Y and the pitch
 * loop drives body +Y onto local vertical. Landing thrust starts only inside 5°.
 * Null trigger fields are off. Altitude and time are OR'd.
 */
export interface TerminalSequenceConfig {
  triggerAltitudeM: number | null;
  triggerTimeS: number | null;
  flipDurationS: number;
  flipThrottle: number;
  landingThrottle: number;
  /** Seconds from entry start. Null means no manual cutoff. */
  manualCutoffS: number | null;
  /**
   * Share of the landing-burn direction taken from anti-horizontal velocity.
   * Omitted or 0 keeps pure local vertical, identical to Pass 6.
   * Ignored while guidanceMode is Proportional.
   */
  horizontalFraction?: number;
  /**
   * FixedFraction is the Pass 7 schedule. Omitted means FixedFraction.
   * Proportional sets the fraction from horizontal speed each step.
   * Powered replaces the altitude gate with a suicide-burn ignition and a closed-loop landing.
   */
  guidanceMode?: "FixedFraction" | "Proportional" | "Powered";
  /** Proportional gain. Default 1. Used only in Proportional mode. */
  proportionalGain?: number;
  /** Reference horizontal speed, m/s. Default 500. */
  proportionalSpeedRefMps?: number;
  /** Upper clamp of the proportional fraction. Default 0.75. */
  maxHorizontalFraction?: number;
  /**
   * Powered flip uses the pitch PD. False locks δ = 0 and never opens the alignment gate.
   * Omitted means the controller is armed.
   */
  flipControllerEnabled?: boolean;
  /**
   * NoseOn is today's axial entry. Omitted means NoseOn.
   * BellyFlop holds broadside through the coast and, in Powered mode,
   * replaces the stopping-distance ignition with the look-ahead.
   */
  entryAttitude?: "NoseOn" | "BellyFlop";
}

/** Case B. Powered flip at 3 km, 60% thrust, then the landing burn. */
export const DEFAULT_TERMINAL_SEQUENCE: TerminalSequenceConfig = {
  triggerAltitudeM: TERMINAL_TRIGGER_ALTITUDE_M,
  triggerTimeS: null,
  flipDurationS: TERMINAL_FLIP_DURATION_S,
  flipThrottle: TERMINAL_FLIP_THROTTLE,
  landingThrottle: TERMINAL_LANDING_THROTTLE,
  manualCutoffS: null,
};

/** Case C. Earlier altitude gate and full thrust. Same flip. */
export const EARLY_TERMINAL_SEQUENCE: TerminalSequenceConfig = {
  triggerAltitudeM: TERMINAL_EARLY_ALTITUDE_M,
  triggerTimeS: null,
  flipDurationS: TERMINAL_FLIP_DURATION_S,
  flipThrottle: TERMINAL_FLIP_THROTTLE,
  landingThrottle: TERMINAL_EARLY_THROTTLE,
  manualCutoffS: null,
};

export interface TerminalCommand {
  phase: TerminalPhase;
  throttle: number;
  direction: Vector3d;
  pitchFromVerticalDeg: number;
  /** True while the flip thrust follows the body and the PD, not a slewed inertial aim. */
  bodyThrust?: boolean;
  /** Present only when a horizontal landing component is commanded. */
  horizontalFraction?: number;
  /** Present only on a proportional landing command. */
  guidanceMode?: "Proportional" | "Powered";
  /** Powered-mode throttle command in [0, 1]. Absent on earlier guidance. */
  commandedThrottle?: number;
  /**
   * Inertial pitch the PD is tracking, same convention as verticalTargetRad.
   * Present on Powered flip and landing commands.
   */
  aimTargetRad?: number;
}

export interface ImpactAssessment {
  verticalMps: number;
  horizontalMps: number;
  speedMps: number;
  kineticEnergyJ: number;
  flag: "nominal" | "RUD";
  peakSpeedMps: number;
}

export function touchdownFlag(verticalMps: number, horizontalMps: number): "nominal" | "RUD" {
  if (Math.abs(verticalMps) <= TERMINAL_NOMINAL_VERTICAL_MPS && horizontalMps <= TERMINAL_NOMINAL_HORIZONTAL_MPS) {
    return "nominal";
  }
  return "RUD";
}

export function pitchFromVerticalDeg(direction: Vector3d, position: Vector3d): number {
  const radius = position.magnitude;
  if (!(radius > 0) || !(direction.magnitude > 0)) return 0;
  const up = position.scale(1 / radius);
  const cosine = Math.max(-1, Math.min(1, direction.normalized.dot(up)));
  return (Math.acos(cosine) * 180) / Math.PI;
}

export function inertialPitchFromYDeg(direction: Vector3d): number {
  const cosine = Math.max(-1, Math.min(1, direction.normalized.y));
  return (Math.acos(cosine) * 180) / Math.PI;
}

function localUp(position: Vector3d): Vector3d {
  const radius = position.magnitude;
  if (!(radius > 0)) return Vector3d.up;
  return position.scale(1 / radius);
}

/** Inertial pitch of a direction, same convention as verticalTargetRad. */
function directionTargetRad(direction: Vector3d): number {
  const radius = direction.magnitude;
  if (!(radius > 0)) return 0;
  return Math.atan2(-direction.x / radius, direction.y / radius);
}

/** Fold the target next to the current pitch so the PD does not take the long way around ±π. */
function nearestPitchTarget(attitude: QuaternionD, desiredRad: number): number {
  const pitch = pitchAngleRad(attitude);
  let target = desiredRad;
  const turn = Math.PI;
  while (target - pitch > turn) target -= 2 * turn;
  while (pitch - target > turn) target += 2 * turn;
  return target;
}

/**
 * Distance to kill the current velocity thrusting against it at the planning throttle.
 * Gravity's component along the velocity is included. Infinite when thrust cannot decelerate.
 */
function stoppingDistanceM(velocity: Vector3d, up: Vector3d, massKg: number, maxThrustN: number, gravityMps2: number): number {
  const speed = velocity.magnitude;
  if (!(speed > 0)) return 0;
  const along = up.dot(velocity) / speed;
  const thrustAccel = (POWERED_PLAN_THROTTLE * maxThrustN) / massKg;
  const deceleration = thrustAccel + gravityMps2 * along;
  if (!(deceleration > 1e-6)) return Number.POSITIVE_INFINITY;
  return (speed * speed) / (2 * deceleration);
}

/** No minimum throttle. Values outside [0, 1] are only the clamp, not a throttle model. */
function clampThrottle(throttle: number): number {
  if (!(throttle > 0)) return 0;
  if (throttle > 1) return 1;
  return throttle;
}

/** Unit slerp. Antiparallel vectors rotate through a perpendicular so the flip stays defined. */
export function slerpUnit(from: Vector3d, to: Vector3d, u: number): Vector3d {
  const a = from.normalized;
  const b = to.normalized;
  const clamped = Math.max(0, Math.min(1, u));
  if (!(a.magnitude > 0)) return b.magnitude > 0 ? b : Vector3d.up;
  if (!(b.magnitude > 0)) return a;
  const dot = Math.max(-1, Math.min(1, a.dot(b)));
  if (dot > 0.999999) return b;
  if (dot < -0.999999) {
    const side = Math.abs(a.y) < 0.9 ? a.cross(Vector3d.up).normalized : a.cross(new Vector3d(1, 0, 0)).normalized;
    return clamped < 0.5 ? slerpUnit(a, side, clamped * 2) : slerpUnit(side, b, clamped * 2 - 1);
  }
  const omega = Math.acos(dot);
  const scale = Math.sin(omega);
  return a
    .scale(Math.sin((1 - clamped) * omega) / scale)
    .add(b.scale(Math.sin(clamped * omega) / scale))
    .normalized;
}

/**
 * Landing direction. fraction <= 0 returns `up` unchanged so Pass 6 stays the same vector.
 * Otherwise normalize((1 - f) * up + f * opposition), with opposition against horizontal velocity.
 */
export function landingThrustDirection(
  up: Vector3d,
  velocity: Vector3d,
  fraction: number,
): { direction: Vector3d; pitchFromVerticalDeg: number } {
  if (!(fraction > 0)) return { direction: up, pitchFromVerticalDeg: 0 };
  const f = fraction > 1 ? 1 : fraction;
  const horizontal = velocity.sub(up.scale(velocity.dot(up)));
  const speed = horizontal.magnitude;
  if (!(speed > 0)) return { direction: up, pitchFromVerticalDeg: 0 };
  const opposition = horizontal.scale(-1 / speed);
  const direction = up.scale(1 - f).add(opposition.scale(f)).normalized;
  const cosine = Math.max(-1, Math.min(1, direction.dot(up)));
  return { direction, pitchFromVerticalDeg: (Math.acos(cosine) * 180) / Math.PI };
}

/**
 * Proportional landing fraction. clamp(k * vh / v_ref, 0, max_fraction).
 * Not called on the FixedFraction path.
 */
export function proportionalHorizontalFraction(config: TerminalSequenceConfig, position: Vector3d, velocity: Vector3d): number {
  const gain = config.proportionalGain ?? TERMINAL_PROPORTIONAL_GAIN;
  const reference = config.proportionalSpeedRefMps ?? TERMINAL_PROPORTIONAL_VREF_MPS;
  let cap = config.maxHorizontalFraction ?? TERMINAL_MAX_HORIZONTAL_FRACTION;
  if (!(cap > 0)) cap = 0;
  const horizontal = horizontalSpeedMps(position, velocity);
  let fraction = reference > 0 ? (gain * horizontal) / reference : 0;
  if (!(fraction > 0)) fraction = 0;
  if (fraction > cap) fraction = cap;
  return fraction;
}

/**
 * Powered flip onto local vertical, then the landing burn.
 * The flip torque is the PD gimbal moment. Landing aim is unchanged.
 */
export interface PoweredVehicleContext {
  massKg: number;
  maxThrustN: number;
  /** Local gravitational acceleration, m/s². Positive. Zero with gravity off. */
  gravityMps2: number;
  /**
   * Altitude where the belly-flop look-ahead reaches terminal speed.
   * Null means that prediction hits the surface still fast. Read only for BellyFlop.
   */
  predictedStopAltitudeM?: number | null;
}

export interface PoweredLandingStats {
  ignitionAltitudeM: number | null;
  peakAimErrorRad: number;
  rmsAimErrorRad: number;
  aimSamples: number;
  throttleMin: number;
  throttleMax: number;
  gateOpenTimeS: number | null;
  landingBurnTimeS: number | null;
  /** Speed at Powered ignition. Null until the trigger. */
  ignitionSpeedMps: number | null;
  /** Largest angle between body +Y and velocity during Flip. */
  peakFlipAoARad: number;
  /** Look-ahead runs. Zero unless BellyFlop asked for them. */
  predictionCount: number;
}

export class TerminalSequence {
  readonly config: TerminalSequenceConfig;
  private triggerAtS: number | null = null;
  private aligned = false;
  private ignitionAim: Vector3d | null = null;
  private terminalLatched = false;
  private terminalAltitudeM = 0;
  private terminalRadialMps = 0;
  private previousTimeS: number | null = null;
  private previousHorizontalMps = 0;
  private previousRadialMps = 0;
  private aimErrorPeakRad = 0;
  private aimErrorSumSq = 0;
  private aimErrorCount = 0;
  private commandedMin = Number.POSITIVE_INFINITY;
  private commandedMax = Number.NEGATIVE_INFINITY;
  ignitionAltitudeM: number | null = null;
  ignitionSpeedMps: number | null = null;
  peakFlipAoARad = 0;
  predictionCount = 0;
  gateOpenTimeS: number | null = null;
  landingBurnTimeS: number | null = null;

  constructor(config: TerminalSequenceConfig) {
    this.config = config;
  }

  get triggerTimeS(): number | null {
    return this.triggerAtS;
  }

  command(
    timeS: number,
    position: Vector3d,
    velocity: Vector3d,
    propellantKg: number,
    altitudeM: number,
    attitude: QuaternionD = QuaternionD.identity,
    omegaZ = 0,
    context?: PoweredVehicleContext,
  ): TerminalCommand {
    if (this.config.guidanceMode === "Powered") {
      return this.poweredCommand(timeS, position, velocity, propellantKg, altitudeM, attitude, omegaZ, context);
    }
    const up = localUp(position);
    if (this.triggerAtS === null) {
      const byTime = this.config.triggerTimeS !== null && timeS >= this.config.triggerTimeS;
      const byAltitude = this.config.triggerAltitudeM !== null && altitudeM > 0 && altitudeM <= this.config.triggerAltitudeM;
      if (byTime || byAltitude) this.triggerAtS = timeS;
    }

    if (this.triggerAtS === null) {
      return { phase: "Coast", throttle: 0, direction: up, pitchFromVerticalDeg: 0 };
    }

    const cutoff = this.config.manualCutoffS !== null && timeS >= this.config.manualCutoffS;
    if (cutoff || propellantKg <= 0) {
      return { phase: "Complete", throttle: 0, direction: up, pitchFromVerticalDeg: 0 };
    }

    const armed = this.config.flipControllerEnabled !== false;
    if (!this.aligned && armed && timeS > this.triggerAtS) {
      const error = verticalPitchErrorRad(attitude, position);
      if (Math.abs(error) <= GIMBAL_LIMIT_RAD) this.aligned = true;
    }

    if (!this.aligned) {
      const target = verticalTargetRad(position);
      const delta = armed ? gimbalCommandRad(attitude, omegaZ, target) : 0;
      const direction = attitude.rotate(bodyThrustDirection(delta));
      return {
        phase: "Flip",
        throttle: this.config.flipThrottle,
        direction,
        pitchFromVerticalDeg: pitchFromVerticalDeg(direction, position),
        bodyThrust: true,
      };
    }

    if (this.config.guidanceMode === "Proportional") {
      const fraction = proportionalHorizontalFraction(this.config, position, velocity);
      const blend = fraction > 1 ? 1 : fraction;
      const aim = landingThrustDirection(up, velocity, blend);
      return {
        phase: "LandingBurn",
        throttle: this.config.landingThrottle,
        direction: aim.direction,
        pitchFromVerticalDeg: aim.pitchFromVerticalDeg,
        horizontalFraction: fraction,
        guidanceMode: "Proportional",
      };
    }

    const fraction = this.config.horizontalFraction;
    if (!(typeof fraction === "number") || !(fraction > 0)) {
      return {
        phase: "LandingBurn",
        throttle: this.config.landingThrottle,
        direction: up,
        pitchFromVerticalDeg: 0,
      };
    }

    const clamped = fraction > 1 ? 1 : fraction;
    const aim = landingThrustDirection(up, velocity, clamped);
    return {
      phase: "LandingBurn",
      throttle: this.config.landingThrottle,
      direction: aim.direction,
      pitchFromVerticalDeg: aim.pitchFromVerticalDeg,
      horizontalFraction: clamped,
    };
  }

  poweredStats(): PoweredLandingStats | null {
    if (this.config.guidanceMode !== "Powered") return null;
    return {
      ignitionAltitudeM: this.ignitionAltitudeM,
      peakAimErrorRad: this.aimErrorPeakRad,
      rmsAimErrorRad: this.aimErrorCount > 0 ? Math.sqrt(this.aimErrorSumSq / this.aimErrorCount) : 0,
      aimSamples: this.aimErrorCount,
      throttleMin: Number.isFinite(this.commandedMin) ? this.commandedMin : 0,
      throttleMax: Number.isFinite(this.commandedMax) ? this.commandedMax : 0,
      gateOpenTimeS: this.gateOpenTimeS,
      landingBurnTimeS: this.landingBurnTimeS,
      ignitionSpeedMps: this.ignitionSpeedMps,
      peakFlipAoARad: this.peakFlipAoARad,
      predictionCount: this.predictionCount,
    };
  }

  /**
   * Suicide-burn ignition, flip onto the ignition retrograde, then a body-following landing burn.
   * Throttle has no floor: anything the law does not need is commanded as zero.
   */
  private poweredCommand(
    timeS: number,
    position: Vector3d,
    velocity: Vector3d,
    propellantKg: number,
    altitudeM: number,
    attitude: QuaternionD,
    omegaZ: number,
    context: PoweredVehicleContext | undefined,
  ): TerminalCommand {
    const up = localUp(position);
    const massKg = context?.massKg ?? 0;
    const maxThrustN = context?.maxThrustN ?? 0;
    const gravityMps2 = context?.gravityMps2 ?? 0;
    const speed = velocity.magnitude;
    const radial = velocity.dot(up);
    const horizontal = velocity.sub(up.scale(radial));
    const horizontalSpeed = horizontal.magnitude;
    const rates = this.poweredRates(timeS, horizontalSpeed, radial);

    if (this.triggerAtS === null && altitudeM > 0 && massKg > 0 && maxThrustN > 0) {
      if (this.config.entryAttitude === "BellyFlop") {
        const predicted = context?.predictedStopAltitudeM;
        const limit = POWERED_TERMINAL_ALTITUDE_M + POWERED_LOOKAHEAD_MARGIN_M;
        if (typeof predicted === "number" && predicted <= limit) {
          this.triggerAtS = timeS;
          this.ignitionAltitudeM = altitudeM;
          this.ignitionSpeedMps = speed;
          this.ignitionAim = speed > 0 ? velocity.scale(-1 / speed) : up;
        }
      } else {
        const stopping = stoppingDistanceM(velocity, up, massKg, maxThrustN, gravityMps2);
        if (stopping + POWERED_IGNITION_MARGIN_M >= altitudeM) {
          this.triggerAtS = timeS;
          this.ignitionAltitudeM = altitudeM;
          this.ignitionAim = speed > 0 ? velocity.scale(-1 / speed) : up;
        }
      }
    }

    if (this.triggerAtS === null || timeS <= this.triggerAtS) {
      this.rememberPowered(timeS, horizontalSpeed, radial);
      return this.poweredCoast(up);
    }

    const cutoff = this.config.manualCutoffS !== null && timeS >= this.config.manualCutoffS;
    if (cutoff || propellantKg <= 0) {
      this.rememberPowered(timeS, horizontalSpeed, radial);
      return this.poweredDone(up);
    }

    const armed = this.config.flipControllerEnabled !== false;
    const flipAim = this.ignitionAim ?? up;
    const flipTarget = nearestPitchTarget(attitude, directionTargetRad(flipAim));
    if (!this.aligned && armed) {
      const error = pitchErrorRad(attitude, flipTarget);
      if (Math.abs(error) <= GIMBAL_LIMIT_RAD) {
        this.aligned = true;
        this.gateOpenTimeS = timeS;
      }
    }

    if (!this.aligned) {
      // A locked nozzle cannot steer. Burning the entry stack straight up at the
      // interface turns the hitting hyperbola into a flyby, so the throttle stays
      // shut and the impact is the real entry. An armed flip that misses the
      // duration cap also drops to zero rather than burning the tanks dry.
      // Belly-flop starts near 90° off retrograde, so it may use the longer cap.
      const flipSpanS = this.config.entryAttitude === "BellyFlop" ? POWERED_FLIP_DURATION_S : this.config.flipDurationS;
      const flipLimit = this.triggerAtS + flipSpanS;
      const flipThrottle = armed && timeS <= flipLimit ? this.config.flipThrottle : 0;
      const delta = armed ? gimbalCommandRad(attitude, omegaZ, flipTarget) : 0;
      const direction = attitude.rotate(bodyThrustDirection(delta));
      this.noteThrottle(flipThrottle);
      this.noteFlipAoA(attitude, velocity);
      this.rememberPowered(timeS, horizontalSpeed, radial);
      return {
        phase: "Flip",
        throttle: flipThrottle,
        direction,
        pitchFromVerticalDeg: pitchFromVerticalDeg(direction, position),
        bodyThrust: true,
        guidanceMode: "Powered",
        commandedThrottle: flipThrottle,
        aimTargetRad: flipTarget,
      };
    }

    const lowSpeed = speed <= POWERED_LOW_SPEED_MPS;
    if (!this.terminalLatched && (altitudeM <= POWERED_TERMINAL_ALTITUDE_M || lowSpeed)) {
      this.terminalLatched = true;
      this.terminalAltitudeM = Math.max(altitudeM, 1);
      this.terminalRadialMps = radial;
    }

    let aim: Vector3d;
    let throttle: number;
    if (!this.terminalLatched) {
      aim = speed > 0 ? velocity.scale(-1 / speed) : up;
      const effective = Math.max(altitudeM - POWERED_TERMINAL_ALTITUDE_M, POWERED_HEFF_FLOOR_M);
      const accel = (speed * speed) / (2 * effective) + gravityMps2;
      throttle = clampThrottle(maxThrustN > 0 ? (massKg * accel) / maxThrustN : 0);
    } else {
      const fraction = Math.max(0, Math.min(1, altitudeM / this.terminalAltitudeM));
      const targetRadial = POWERED_TOUCHDOWN_RADIAL_MPS + (this.terminalRadialMps - POWERED_TOUCHDOWN_RADIAL_MPS) * fraction;
      const belly = this.config.entryAttitude === "BellyFlop";
      const horizontalKp = belly ? POWERED_BELLY_HORIZONTAL_KP : POWERED_HORIZONTAL_KP;
      let tilt = horizontalKp * horizontalSpeed + POWERED_HORIZONTAL_KD * rates.horizontalDot;
      if (tilt > POWERED_MAX_TILT_RAD) tilt = POWERED_MAX_TILT_RAD;
      if (!(tilt > 0)) tilt = 0;
      if (horizontalSpeed > 1e-8) {
        const oppose = horizontal.scale(-1 / horizontalSpeed);
        aim = up.scale(Math.cos(tilt)).add(oppose.scale(Math.sin(tilt))).normalized;
      } else {
        aim = up;
      }
      const radialKp = belly ? POWERED_BELLY_RADIAL_KP : POWERED_RADIAL_KP;
      let upward = gravityMps2 + radialKp * (targetRadial - radial) - POWERED_RADIAL_KD * rates.radialDot;
      // Throttle is along the tilted body axis. Divide by cos so the vertical
      // piece stays the radial law. Tilt 0 is the unscaled command.
      if (belly && tilt > 0) {
        const cosine = Math.cos(tilt);
        if (cosine > 0) upward /= cosine;
      }
      throttle = clampThrottle(maxThrustN > 0 ? (massKg * upward) / maxThrustN : 0);
    }

    const target = nearestPitchTarget(attitude, directionTargetRad(aim));
    const delta = armed ? gimbalCommandRad(attitude, omegaZ, target) : 0;
    const direction = attitude.rotate(bodyThrustDirection(delta));
    this.noteThrottle(throttle);
    this.noteAim(direction, aim);
    this.rememberPowered(timeS, horizontalSpeed, radial);
    if (this.landingBurnTimeS === null) this.landingBurnTimeS = timeS;
    return {
      phase: "LandingBurn",
      throttle,
      direction,
      pitchFromVerticalDeg: pitchFromVerticalDeg(direction, position),
      bodyThrust: true,
      guidanceMode: "Powered",
      commandedThrottle: throttle,
      aimTargetRad: target,
    };
  }

  private poweredCoast(up: Vector3d): TerminalCommand {
    this.noteThrottle(0);
    return {
      phase: "Coast",
      throttle: 0,
      direction: up,
      pitchFromVerticalDeg: 0,
      guidanceMode: "Powered",
      commandedThrottle: 0,
    };
  }

  private poweredDone(up: Vector3d): TerminalCommand {
    this.noteThrottle(0);
    return {
      phase: "Complete",
      throttle: 0,
      direction: up,
      pitchFromVerticalDeg: 0,
      guidanceMode: "Powered",
      commandedThrottle: 0,
    };
  }

  private poweredRates(timeS: number, horizontalSpeed: number, radial: number): { horizontalDot: number; radialDot: number } {
    if (this.previousTimeS === null) return { horizontalDot: 0, radialDot: 0 };
    const dt = Math.max(1e-6, timeS - this.previousTimeS);
    return {
      horizontalDot: (horizontalSpeed - this.previousHorizontalMps) / dt,
      radialDot: (radial - this.previousRadialMps) / dt,
    };
  }

  private rememberPowered(timeS: number, horizontalSpeed: number, radial: number) {
    this.previousTimeS = timeS;
    this.previousHorizontalMps = horizontalSpeed;
    this.previousRadialMps = radial;
  }

  private noteThrottle(throttle: number) {
    if (throttle < this.commandedMin) this.commandedMin = throttle;
    if (throttle > this.commandedMax) this.commandedMax = throttle;
  }

  private noteAim(direction: Vector3d, aim: Vector3d) {
    const scale = direction.magnitude * aim.magnitude;
    if (!(scale > 0)) return;
    const cosine = Math.max(-1, Math.min(1, direction.dot(aim) / scale));
    const error = Math.acos(cosine);
    if (error > this.aimErrorPeakRad) this.aimErrorPeakRad = error;
    this.aimErrorSumSq += error * error;
    this.aimErrorCount += 1;
  }

  private noteFlipAoA(attitude: QuaternionD, velocity: Vector3d) {
    const speed = velocity.magnitude;
    if (!(speed > 0)) return;
    const nose = attitude.rotate(Vector3d.up);
    const cosine = Math.max(-1, Math.min(1, nose.dot(velocity) / speed));
    const aoa = Math.acos(cosine);
    if (aoa > this.peakFlipAoARad) this.peakFlipAoARad = aoa;
  }
}

export function assessImpact(state: VehicleState, peakSpeedMps: number): ImpactAssessment {
  const radius = state.position.magnitude;
  const vertical = radius > 0 ? state.velocity.dot(state.position) / radius : 0;
  const horizontal = horizontalSpeedMps(state.position, state.velocity);
  const speed = state.velocity.magnitude;
  return {
    verticalMps: vertical,
    horizontalMps: horizontal,
    speedMps: speed,
    kineticEnergyJ: 0.5 * state.totalMassKg * speed * speed,
    flag: touchdownFlag(vertical, horizontal),
    peakSpeedMps,
  };
}

/**
 * Linear segment between two RK4 states, solved so |r| = R.
 * u is the fraction of the step. Position is then projected onto the sphere.
 */
export function surfaceState(before: VehicleState, after: VehicleState, radiusM: number): { u: number; state: VehicleState } {
  const dp = after.position.sub(before.position);
  const a = dp.sqrMagnitude;
  const b = 2 * before.position.dot(dp);
  const c = before.position.sqrMagnitude - radiusM * radiusM;
  let u = 1;
  if (a > 0) {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const root = Math.sqrt(disc);
      const candidates = [(-b - root) / (2 * a), (-b + root) / (2 * a)].filter((value) => value >= -1e-9 && value <= 1 + 1e-9);
      if (candidates.length > 0) u = Math.max(0, Math.min(1, Math.min(...candidates)));
    }
  }
  const mix = (start: number, end: number) => start + (end - start) * u;
  const position = before.position.add(dp.scale(u));
  const onSurface = position.magnitude > 0 ? position.normalized.scale(radiusM) : new Vector3d(0, radiusM, 0);
  const propellant = Math.max(0, mix(before.propellantMassKg, after.propellantMassKg));
  return {
    u,
    state: {
      position: onSurface,
      velocity: new Vector3d(
        mix(before.velocity.x, after.velocity.x),
        mix(before.velocity.y, after.velocity.y),
        mix(before.velocity.z, after.velocity.z),
      ),
      propellantMassKg: propellant,
      totalMassKg: before.totalMassKg + (after.totalMassKg - before.totalMassKg) * u,
      thrustIntegratedDeltaVMps: mix(before.thrustIntegratedDeltaVMps, after.thrustIntegratedDeltaVMps),
      initialAttitude: before.initialAttitude,
      angularVelocityBody: new Vector3d(
        mix(before.angularVelocityBody.x, after.angularVelocityBody.x),
        mix(before.angularVelocityBody.y, after.angularVelocityBody.y),
        mix(before.angularVelocityBody.z, after.angularVelocityBody.z),
      ),
      gimbalRad: before.gimbalRad,
      controllerEnabled: before.controllerEnabled,
      pitchTargetRad: before.pitchTargetRad,
      flipHold: before.flipHold,
      attitude:
        before.attitude.x === after.attitude.x &&
        before.attitude.y === after.attitude.y &&
        before.attitude.z === after.attitude.z &&
        before.attitude.w === after.attitude.w
          ? before.attitude
          : slerpAttitude(before.attitude, after.attitude, u),
    },
  };
}

function slerpAttitude(from: QuaternionD, to: QuaternionD, u: number): QuaternionD {
  let target = to;
  let dot = from.dot(to);
  if (dot < 0) {
    target = new QuaternionD(-to.x, -to.y, -to.z, -to.w);
    dot = -dot;
  }
  if (dot > 0.9995) {
    return from.add(target.sub(from).scale(u)).normalized;
  }
  const theta = Math.acos(Math.min(1, dot));
  const s = Math.sin(theta);
  const a = Math.sin((1 - u) * theta) / s;
  const b = Math.sin(u * theta) / s;
  return from.scale(a).add(target.scale(b)).normalized;
}

export function formatTerminalSuffix(frame: TelemetryFrame): string {
  const phase = frame.sequencePhase ?? "Coast";
  const pitch = frame.thrustPitchFromVerticalDeg ?? 0;
  const radial = frame.radialMps ?? 0;
  let line = ` | phase=${phase} | pitchv=${pitch.toFixed(4)} deg | vrad=${radial.toFixed(4)}`;
  if (frame.impactFlag === "nominal" || frame.impactFlag === "RUD") {
    line += ` | impact=${frame.impactFlag} | ke=${(frame.impactKineticEnergyJ ?? 0).toExponential(6)} J | vimp=${(frame.impactSpeedMps ?? 0).toFixed(4)} | vrad_imp=${(frame.impactVerticalMps ?? 0).toFixed(4)} | vhimp=${(frame.impactHorizontalMps ?? 0).toFixed(4)} | vpeak=${(frame.peakSpeedMps ?? 0).toFixed(4)}`;
  }
  const fraction = frame.horizontalFraction ?? 0;
  const burnOrImpact = phase === "LandingBurn" || frame.impactFlag === "nominal" || frame.impactFlag === "RUD";
  if (frame.guidanceMode === "Proportional" && burnOrImpact) {
    line += ` | guide=Proportional | hf=${fraction.toFixed(4)} | herr=${pitch.toFixed(4)} deg`;
  } else if (frame.guidanceMode === "Powered" && burnOrImpact) {
    line += ` | guide=Powered | thr=${(frame.commandedThrottle ?? 0).toFixed(4)}`;
  } else if (fraction > 0 && burnOrImpact) {
    line += ` | hf=${fraction.toFixed(4)} | herr=${pitch.toFixed(4)} deg`;
  }
  return line;
}
