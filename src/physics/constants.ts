/** Standard gravity. Converts Isp to exhaust velocity. Not local gravitational acceleration. */
export const G0_MPS2 = 9.80665;

export const DRY_MASS_KG = 120_000;
export const INITIAL_PROPELLANT_KG = 1_200_000;
export const INITIAL_MASS_KG = DRY_MASS_KG + INITIAL_PROPELLANT_KG;

export const MAX_VACUUM_THRUST_N = 15_000_000;
export const VACUUM_ISP_S = 380;

export const DRAG_CD = 0.5;
export const DRAG_AREA_M2 = 60;

/** Fixed major step. 1/50 s = 0.02 s, so step index / STEP_HZ is exact at log marks. */
export const STEP_HZ = 50;
export const FIXED_DT_S = 1 / STEP_HZ;
export const BURN_DURATION_S = 90;
export const LOG_INTERVAL_S = 5;

export const EARTH_MU_M3_S2 = 3.986004418e14;
export const EARTH_RADIUS_M = 6_371_000;
export const EARTH_RHO0_KG_M3 = 1.225;
export const EARTH_SCALE_HEIGHT_M = 8_500;
/** Earth J2. Stored for later passes. The Pass 1 verification leaves it off. */
export const EARTH_J2 = 1.08262668e-3;

export const MARS_MU_M3_S2 = 4.282837e13;
export const MARS_RADIUS_M = 3_389_500;
export const MARS_RHO0_KG_M3 = 0.02;
export const MARS_SCALE_HEIGHT_M = 11_100;
export const MARS_J2 = 1.96045e-3;

/** Local speed-of-sound approximation for Mach. Not a thermodynamic model. */
export const EARTH_SPEED_OF_SOUND_MPS = 340;
export const MARS_SPEED_OF_SOUND_MPS = 240;

/** Mars entry interface. Used only when that start is selected. */
export const MARS_ENTRY_ALTITUDE_M = 125_000;
export const MARS_ENTRY_SPEED_MPS = 6_000;
export const MARS_ENTRY_FLIGHT_PATH_DEG = -12;
export const MARS_ENTRY_PROPELLANT_KG = 50_000;
export const MARS_SURFACE_BURN_S = 60;
export const MARS_ENTRY_END_S = 300;

/** Powered terminal sequence. Used only when that mode is armed on a Mars entry. */
export const TERMINAL_TRIGGER_ALTITUDE_M = 3_000;
export const TERMINAL_FLIP_DURATION_S = 8;
export const TERMINAL_FLIP_THROTTLE = 0.6;
export const TERMINAL_LANDING_THROTTLE = 0.6;
export const TERMINAL_NOMINAL_VERTICAL_MPS = 2;
export const TERMINAL_NOMINAL_HORIZONTAL_MPS = 0.5;
export const TERMINAL_EARLY_ALTITUDE_M = 5_000;
export const TERMINAL_EARLY_THROTTLE = 1;
export const TERMINAL_MAX_TIME_S = 2_400;

/** Proportional landing law. Used only when that guidance mode is selected. */
export const TERMINAL_PROPORTIONAL_GAIN = 1;
export const TERMINAL_PROPORTIONAL_VREF_MPS = 500;
export const TERMINAL_MAX_HORIZONTAL_FRACTION = 0.75;

/**
 * Closed-loop powered landing. Read only when guidanceMode is "Powered".
 * No minimum throttle is modelled: the command is clamped to [0, 1] and may be zero.
 */
/** Planning throttle for the suicide-burn ignition distance. */
export const POWERED_PLAN_THROTTLE = 0.8;
/**
 * Ignite when stopping distance + this margin reaches altitude.
 * 500 m is about half a second at a 1 km/s descent, so the flip finishes
 * with altitude still left under the braking law.
 */
export const POWERED_IGNITION_MARGIN_M = 500;
/** Gravity-turn braking hands over at this altitude. Inside the 50–150 m band. */
export const POWERED_TERMINAL_ALTITUDE_M = 100;
/** Or when speed has already fallen this low, so braking does not fly into the surface. */
export const POWERED_LOW_SPEED_MPS = 25;
/** Floor on h − h_terminal so v²/(2 h_eff) stays finite. */
export const POWERED_HEFF_FLOOR_M = 5;
/** Target radial rate at the surface, m/s. Outward positive. Inside −1.0 to −1.5. */
export const POWERED_TOUCHDOWN_RADIAL_MPS = -1.2;
/** Terminal aim may lean at most this far off local up, toward anti-horizontal. */
export const POWERED_MAX_TILT_RAD = (10 * Math.PI) / 180;
/** rad per (m/s). 20 m/s of horizontal speed asks for about 6.9°. */
export const POWERED_HORIZONTAL_KP = 0.006;
/** Seconds. Damps the horizontal-speed rate inside the tilt command. */
export const POWERED_HORIZONTAL_KD = 0.15;
/** 1/s. Extra upward acceleration per m/s of radial-speed error. */
export const POWERED_RADIAL_KP = 0.35;
/** Seconds. Extra upward acceleration opposing a rising descent rate. */
export const POWERED_RADIAL_KD = 0.8;

/**
 * Belly-flop entry. Used only when entryAttitude is "BellyFlop".
 * Nose-on CdA is the existing 0.5 × 60 m². Broadside is 1.2 × 50 m × 4.5 m.
 */
export const BELLYFLOP_NOSE_CDA_M2 = 0.5 * 60;
export const BELLYFLOP_BROADSIDE_CDA_M2 = 1.2 * 50 * 4.5;
/**
 * Ignite when the look-ahead burn reaches terminal speed at or below
 * the terminal height plus this margin. 300 m leaves the flip and the
 * throttle ramp room under a 100 m handover.
 */
export const POWERED_LOOKAHEAD_MARGIN_M = 300;
/** How often the side prediction is started. */
export const POWERED_PREDICT_INTERVAL_S = 0.5;
/** Predictor step. Not coarser than 0.1 s. */
export const POWERED_PREDICT_STEP_S = 0.1;
/** Predictor gives up after this much internal time and reports no stop. */
export const POWERED_PREDICT_HORIZON_S = 900;
/**
 * PD flip from broadside is slower than a rigid bang-coast. The saturated
 * time is scaled by this so the prediction coasts about as long as the real flip.
 */
export const POWERED_FLIP_TIME_SCALE = 2;
/**
 * Broadside is about 90°. The 8 s terminal cap is tight once the vehicle is heavy,
 * so the belly-flop flip may use this longer window. The 8 s constant is unchanged.
 */
export const POWERED_FLIP_DURATION_S = 16;
/**
 * Radial gain used only on a belly-flop landing. The shared 0.35 gain lags
 * the moving terminal target by several m/s after the 25 m/s handover, so the
 * broadside entry never reaches the −1.2 m/s aim. 2 /s tracks it inside the
 * ±2 m/s gate without changing the Powered law used by every other entry.
 */
export const POWERED_BELLY_RADIAL_KP = 2;
/**
 * rad per (m/s). Belly terminal horizontal gain. The shared 0.006 was sized for
 * tens of m/s, so a 1 m/s residual at the 25 m/s handover only leans a fraction
 * of a degree and touchdown horizontal stays near 0.5 m/s. 0.02 asks for about
 * 1.1° at 1 m/s and still saturates at the 10° tilt cap.
 */
export const POWERED_BELLY_HORIZONTAL_KP = 0.02;
/**
 * Belly-flop entry load. Smallest sweep point from 50 t to 200 t that touches
 * down inside the gate with at least 10% of the load still aboard.
 */
export const POWERED_LANDING_ENTRY_PROPELLANT_KG = 150_000;


