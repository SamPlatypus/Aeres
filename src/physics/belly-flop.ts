import { GIMBAL_LIMIT_RAD } from "./attitude-controller.ts";
import {
  BELLYFLOP_BROADSIDE_CDA_M2,
  BELLYFLOP_NOSE_CDA_M2,
  DRY_MASS_KG,
  G0_MPS2,
  POWERED_FLIP_TIME_SCALE,
  POWERED_LOW_SPEED_MPS,
  POWERED_PLAN_THROTTLE,
  POWERED_PREDICT_HORIZON_S,
  POWERED_PREDICT_STEP_S,
  VACUUM_ISP_S,
} from "./constants.ts";
import { principalMoments, THRUST_AXIAL_OFFSET_M } from "./cylinder-inertia.ts";
import { altitudeM, atmosphericDensityKgM3, gravitationalAcceleration, type PlanetaryEnvironment } from "./planetary-environment.ts";
import { QuaternionD } from "./quaternion.ts";
import { Vector3d } from "./vector3d.ts";

/** CdA(α) = nose·cos²α + broadside·sin²α. α is the angle between body +Y and velocity. */
export function bellyFlopDragAreaM2(attitude: QuaternionD, velocity: Vector3d): number {
  const speed = velocity.magnitude;
  if (!(speed > 0)) return BELLYFLOP_NOSE_CDA_M2;
  const nose = attitude.rotate(Vector3d.up);
  const cosine = Math.max(-1, Math.min(1, nose.dot(velocity) / speed));
  const cos2 = cosine * cosine;
  return BELLYFLOP_NOSE_CDA_M2 * cos2 + BELLYFLOP_BROADSIDE_CDA_M2 * (1 - cos2);
}

/**
 * Nose in the trajectory plane, perpendicular to velocity, on the outward side.
 * The engine (−Y) then sits toward the planet, and the retrograde flip swings it
 * forward along the velocity. Pure Z pitch matches the powered PD.
 */
export function bellyFlopHold(position: Vector3d, velocity: Vector3d): { attitude: QuaternionD; pitchRad: number } {
  const speed = velocity.magnitude;
  const up = position.magnitude > 0 ? position.normalized : Vector3d.up;
  let nose = up;
  if (speed > 1e-6) {
    const tangent = velocity.scale(1 / speed);
    const lifted = up.sub(tangent.scale(up.dot(tangent)));
    if (lifted.magnitude > 1e-8) {
      nose = lifted.normalized;
    } else {
      const side = Math.abs(tangent.y) < 0.9 ? tangent.cross(Vector3d.up) : tangent.cross(new Vector3d(1, 0, 0));
      nose = side.magnitude > 0 ? side.normalized : up;
    }
  }
  const pitchRad = Math.atan2(-nose.x, nose.y);
  return { attitude: QuaternionD.fromAxisAngle(new Vector3d(0, 0, 1), pitchRad), pitchRad };
}

/** Seconds for a saturated ±5° gimbal to cover 90°, scaled to the measured PD. */
export function estimateFlipTimeS(massKg: number, maxThrustN: number, flipThrottle: number): number {
  const thrust = Math.max(0, flipThrottle) * maxThrustN;
  const moment = THRUST_AXIAL_OFFSET_M * thrust * Math.sin(GIMBAL_LIMIT_RAD);
  const inertia = principalMoments(Math.max(massKg, DRY_MASS_KG)).izz;
  if (!(moment > 0) || !(inertia > 0)) return 8;
  const alpha = moment / inertia;
  const travel = Math.PI / 2 - GIMBAL_LIMIT_RAD;
  const saturated = Math.sqrt((2 * Math.max(travel, 0)) / alpha);
  const settle = Math.sqrt((2 * GIMBAL_LIMIT_RAD) / alpha);
  return (saturated + settle) * POWERED_FLIP_TIME_SCALE;
}

export interface BellyPrediction {
  /** Altitude where speed falls to the terminal speed. Null if the surface arrives first. */
  stopAltitudeM: number | null;
}

/**
 * Point-mass look-ahead. Does not read or write the real vehicle.
 * Coasts broadside for the flip estimate, then burns retrograde at the planning throttle
 * with nose-on drag. Gravity and density are the flight functions.
 */
export function predictBellyStop(env: PlanetaryEnvironment, position: Vector3d, velocity: Vector3d, propellantKg: number, massKg: number, maxThrustN: number, flipThrottle: number): BellyPrediction {
  const flipS = estimateFlipTimeS(massKg, maxThrustN, flipThrottle);
  const exhaust = VACUUM_ISP_S * G0_MPS2;
  const dt = POWERED_PREDICT_STEP_S;
  let r = position;
  let v = velocity;
  let prop = propellantKg;
  let mass = Math.max(massKg, DRY_MASS_KG);
  const steps = Math.ceil(POWERED_PREDICT_HORIZON_S / dt);
  for (let i = 0; i < steps; i++) {
    const timeS = i * dt;
    const burning = timeS >= flipS && prop > 0;
    const cda = burning ? BELLYFLOP_NOSE_CDA_M2 : BELLYFLOP_BROADSIDE_CDA_M2;
    const thrustN = burning ? POWERED_PLAN_THROTTLE * maxThrustN : 0;
    const next = pointMassRk4(env, r, v, mass, cda, thrustN, dt);
    r = next.position;
    v = next.velocity;
    if (thrustN > 0 && exhaust > 0) {
      const burned = Math.min(prop, (thrustN / exhaust) * dt);
      prop -= burned;
      mass = DRY_MASS_KG + Math.max(0, prop);
    }
    const altitude = altitudeM(env, r);
    if (burning && v.magnitude <= POWERED_LOW_SPEED_MPS) return { stopAltitudeM: altitude };
    if (!(altitude > 0)) return { stopAltitudeM: null };
  }
  return { stopAltitudeM: null };
}

function pointAccel(env: PlanetaryEnvironment, position: Vector3d, velocity: Vector3d, massKg: number, cda: number, thrustN: number): Vector3d {
  let accel = gravitationalAcceleration(env, position);
  const speed = velocity.magnitude;
  if (!(speed > 0) || !(massKg > 0)) return accel;
  const density = atmosphericDensityKgM3(env, position);
  if (density > 0 && cda > 0) {
    const dragN = 0.5 * density * speed * speed * cda;
    accel = accel.add(velocity.scale(-dragN / (speed * massKg)));
  }
  if (thrustN > 0) accel = accel.add(velocity.scale(-thrustN / (speed * massKg)));
  return accel;
}

function pointMassRk4(env: PlanetaryEnvironment, position: Vector3d, velocity: Vector3d, massKg: number, cda: number, thrustN: number, dt: number): { position: Vector3d; velocity: Vector3d } {
  const k1v = pointAccel(env, position, velocity, massKg, cda, thrustN);
  const k1r = velocity;
  const k2v = pointAccel(env, position.add(k1r.scale(dt * 0.5)), velocity.add(k1v.scale(dt * 0.5)), massKg, cda, thrustN);
  const k2r = velocity.add(k1v.scale(dt * 0.5));
  const k3v = pointAccel(env, position.add(k2r.scale(dt * 0.5)), velocity.add(k2v.scale(dt * 0.5)), massKg, cda, thrustN);
  const k3r = velocity.add(k2v.scale(dt * 0.5));
  const k4v = pointAccel(env, position.add(k3r.scale(dt)), velocity.add(k3v.scale(dt)), massKg, cda, thrustN);
  const k4r = velocity.add(k3v.scale(dt));
  return {
    position: position.add(k1r.add(k2r.scale(2)).add(k3r.scale(2)).add(k4r).scale(dt / 6)),
    velocity: velocity.add(k1v.add(k2v.scale(2)).add(k3v.scale(2)).add(k4v).scale(dt / 6)),
  };
}
