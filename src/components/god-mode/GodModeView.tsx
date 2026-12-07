import { useEffect, useMemo, useRef, useState } from "react";
import { EARTH_RADIUS_M, MARS_RADIUS_M } from "@/physics/constants";
import type { TelemetryFrame } from "@/physics/telemetry";

const EARTH_COLOR = 0x14343d;
const MARS_COLOR = 0x8a4632;
const TRAJECTORY_COLOR = 0xe07a3d;
const CLEAR = 0x0e1110;

type CameraMode = "overview" | "chase" | "horizon";

const CAMERA_HINT: Record<CameraMode, string> = {
  overview: "Drag to orbit. Scroll to zoom.",
  chase: "Following vehicle. Drag to orbit around it.",
  horizon: "Local vertical is up. Drag to orbit.",
};

const COARSE_HINT: Record<CameraMode, string> = {
  overview: "Drag to orbit. Pinch to zoom.",
  chase: "Following vehicle. Drag to orbit.",
  horizon: "Local vertical is up. Drag to orbit.",
};

interface Corridor {
  positions: Float32Array;
  originX: number;
  originY: number;
  originZ: number;
  altitudeScale: number;
  radiusM: number;
  spanM: number;
}

function buildCorridor(frames: TelemetryFrame[], radiusM: number): Corridor | null {
  const count = frames.length;
  if (count === 0) return null;
  let maxAlt = 1;
  let track = 0;
  const x0 = frames[0].positionX;
  const y0 = frames[0].positionY;
  const z0 = frames[0].positionZ;
  const r0 = Math.hypot(x0, y0, z0);
  const gx0 = r0 > 0 ? (x0 / r0) * radiusM : 0;
  const gy0 = r0 > 0 ? (y0 / r0) * radiusM : radiusM;
  const gz0 = r0 > 0 ? (z0 / r0) * radiusM : 0;
  for (let i = 0; i < count; i += 1) {
    const x = frames[i].positionX;
    const y = frames[i].positionY;
    const z = frames[i].positionZ;
    const r = Math.hypot(x, y, z);
    const alt = r - radiusM;
    if (alt > maxAlt) maxAlt = alt;
    if (r <= 0) continue;
    const dx = (x / r) * radiusM - gx0;
    const dy = (y / r) * radiusM - gy0;
    const dz = (z / r) * radiusM - gz0;
    const chord = Math.hypot(dx, dy, dz);
    if (chord > track) track = chord;
  }
  const targetAlt = Math.max(track * 0.35, radiusM * 0.018);
  const altitudeScale = Math.max(1, targetAlt / maxAlt);
  const lift = (x: number, y: number, z: number) => {
    const r = Math.hypot(x, y, z);
    if (r === 0) return [0, radiusM, 0] as const;
    const alt = Math.max(0, r - radiusM);
    const scale = (radiusM + alt * altitudeScale) / r;
    return [x * scale, y * scale, z * scale] as const;
  };
  const origin = lift(x0, y0, z0);
  const positions = new Float32Array(Math.max(count, 2) * 3);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const [x, y, z] = lift(frames[i].positionX, frames[i].positionY, frames[i].positionZ);
    const sx = x - origin[0];
    const sy = y - origin[1];
    const sz = z - origin[2];
    positions[i * 3] = sx;
    positions[i * 3 + 1] = sy;
    positions[i * 3 + 2] = sz;
    if (sx < minX) minX = sx;
    if (sy < minY) minY = sy;
    if (sz < minZ) minZ = sz;
    if (sx > maxX) maxX = sx;
    if (sy > maxY) maxY = sy;
    if (sz > maxZ) maxZ = sz;
  }
  if (count === 1) {
    positions[3] = positions[0];
    positions[4] = positions[1];
    positions[5] = positions[2];
  }
  const spanM = Math.max(maxX - minX, maxY - minY, maxZ - minZ, radiusM * 0.01);
  return {
    positions,
    originX: origin[0],
    originY: origin[1],
    originZ: origin[2],
    altitudeScale,
    radiusM,
    spanM,
  };
}

function formatScale(scale: number): string {
  if (scale <= 1.05) return "TRUE SCALE · ATTITUDE TRUE";
  const factor = scale >= 10 ? scale.toFixed(0) : scale.toFixed(1);
  return `ALTITUDE ×${factor} · ATTITUDE TRUE`;
}

export function GodModeView({
  frames,
  body,
  frameIndex,
  events,
}: {
  frames: TelemetryFrame[];
  body: "earth" | "mars";
  frameIndex: number;
  events: { short: string; index: number }[];
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<((index: number) => void) | null>(null);
  const setCameraModeRef = useRef<((mode: CameraMode) => void) | null>(null);
  const indexRef = useRef(frameIndex);
  const [cameraMode, setCameraMode] = useState<CameraMode>("overview");
  const cameraModeRef = useRef<CameraMode>("overview");
  const [failed, setFailed] = useState(false);
  const [coarse, setCoarse] = useState(false);
  const [paused, setPaused] = useState(false);
  const [sceneKey, setSceneKey] = useState(0);
  indexRef.current = frameIndex;
  cameraModeRef.current = cameraMode;
  const radiusM = body === "mars" ? MARS_RADIUS_M : EARTH_RADIUS_M;
  const corridor = useMemo(() => buildCorridor(frames, radiusM), [frames, radiusM]);
  const bodyName = body === "mars" ? "Mars" : "Earth";

  useEffect(() => {
    const query = window.matchMedia("(pointer: coarse)");
    const apply = () => setCoarse(query.matches);
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !corridor) return;
    let alive = true;
    let dispose = () => {};
    setFailed(false);
    setPaused(false);

    void (async () => {
      try {
        const [THREE, orbitMod, labelMod, line2Mod, lineMatMod, lineGeoMod] = await Promise.all([
          import("three"),
          import("three/addons/controls/OrbitControls.js"),
          import("three/addons/renderers/CSS2DRenderer.js"),
          import("three/addons/lines/Line2.js"),
          import("three/addons/lines/LineMaterial.js"),
          import("three/addons/lines/LineGeometry.js"),
        ]);
        if (!alive || hostRef.current !== host) return;

        const scene = new THREE.Scene();
        const width = Math.max(1, host.clientWidth);
        const height = Math.max(1, host.clientHeight);
        const camera = new THREE.PerspectiveCamera(45, width / height, Math.max(1, corridor.spanM * 0.001), corridor.radiusM * 8);
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance" });
        const pointerQuery = window.matchMedia("(pointer: coarse)");
        let coarsePointer = pointerQuery.matches;
        const dpr = window.devicePixelRatio || 1;
        let ratio = Math.min(dpr, coarsePointer ? 1.5 : 2);
        if (ratio < 1) ratio = 1;
        renderer.setPixelRatio(ratio);
        renderer.setSize(width, height, false);
        renderer.setClearColor(CLEAR, 1);
        renderer.domElement.className = "block h-full w-full";
        host.appendChild(renderer.domElement);

        const labels = new labelMod.CSS2DRenderer();
        labels.setSize(width, height);
        labels.domElement.style.position = "absolute";
        labels.domElement.style.inset = "0";
        labels.domElement.style.pointerEvents = "none";
        host.appendChild(labels.domElement);

        const planetGeometry = new THREE.SphereGeometry(corridor.radiusM, 64, 32);
        const planetMaterial = new THREE.MeshStandardMaterial({
          color: body === "mars" ? MARS_COLOR : EARTH_COLOR,
          roughness: 1,
          metalness: 0,
        });
        const planet = new THREE.Mesh(planetGeometry, planetMaterial);
        planet.position.set(-corridor.originX, -corridor.originY, -corridor.originZ);
        scene.add(planet);

        scene.add(new THREE.AmbientLight(0xffffff, 0.4));
        const sun = new THREE.DirectionalLight(0xfff4e5, 2.4);
        sun.position.set(corridor.radiusM, corridor.radiusM * 0.35, corridor.radiusM * 0.7);
        scene.add(sun);

        const geometry = new lineGeoMod.LineGeometry();
        geometry.setPositions(corridor.positions);
        const material = new lineMatMod.LineMaterial({
          color: TRAJECTORY_COLOR,
          linewidth: 2.5,
          worldUnits: false,
          transparent: true,
          opacity: 0.28,
        });
        material.resolution.set(width, height);
        const trajectory = new line2Mod.Line2(geometry, material);
        scene.add(trajectory);

        const flownGeometry = new lineGeoMod.LineGeometry();
        flownGeometry.setPositions(corridor.positions);
        const flownMaterial = new lineMatMod.LineMaterial({
          color: TRAJECTORY_COLOR,
          linewidth: 2.5,
          worldUnits: false,
        });
        flownMaterial.resolution.set(width, height);
        const flown = new line2Mod.Line2(flownGeometry, flownMaterial);
        scene.add(flown);

        const length = corridor.spanM * 0.04;
        const bodyRadius = length * 0.16;
        const noseLength = length * 0.34;
        const bodyLength = length - noseLength;
        const bodyGeometry = new THREE.CylinderGeometry(bodyRadius, bodyRadius * 0.9, bodyLength, 12);
        const noseGeometry = new THREE.ConeGeometry(bodyRadius * 0.9, noseLength, 12);
        const glyphMaterial = new THREE.MeshStandardMaterial({ color: 0xe7eef2, roughness: 0.42, metalness: 0.12 });
        const glyph = new THREE.Group();
        const bodyMesh = new THREE.Mesh(bodyGeometry, glyphMaterial);
        bodyMesh.position.y = -length / 2 + bodyLength / 2;
        const noseMesh = new THREE.Mesh(noseGeometry, glyphMaterial);
        noseMesh.position.y = -length / 2 + bodyLength + noseLength / 2;
        glyph.add(bodyMesh, noseMesh);

        const plumeLength = length * 2.4;
        const plumeGeometry = new THREE.ConeGeometry(bodyRadius * 0.8, plumeLength, 12);
        const plumeMaterial = new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0.92 });
        const plumePivot = new THREE.Group();
        plumePivot.position.y = -length / 2;
        const plumeScale = new THREE.Group();
        const plume = new THREE.Mesh(plumeGeometry, plumeMaterial);
        plume.rotation.x = Math.PI;
        plume.position.y = -plumeLength / 2;
        plumeScale.add(plume);
        plumePivot.add(plumeScale);
        glyph.add(plumePivot);
        scene.add(glyph);

        const halfWidth = corridor.spanM * 0.006;
        const ribbonPositions = new Float32Array(frames.length * 6);
        const ribbonLateral = new THREE.Vector3();
        const ribbonQuat = new THREE.Quaternion();
        for (let i = 0; i < frames.length; i += 1) {
          const sample = frames[i];
          ribbonQuat.set(sample.quaternionX, sample.quaternionY, sample.quaternionZ, sample.quaternionW);
          ribbonLateral.set(1, 0, 0).applyQuaternion(ribbonQuat).multiplyScalar(halfWidth);
          const px = corridor.positions[i * 3];
          const py = corridor.positions[i * 3 + 1];
          const pz = corridor.positions[i * 3 + 2];
          const offset = i * 6;
          ribbonPositions[offset] = px - ribbonLateral.x;
          ribbonPositions[offset + 1] = py - ribbonLateral.y;
          ribbonPositions[offset + 2] = pz - ribbonLateral.z;
          ribbonPositions[offset + 3] = px + ribbonLateral.x;
          ribbonPositions[offset + 4] = py + ribbonLateral.y;
          ribbonPositions[offset + 5] = pz + ribbonLateral.z;
        }
        const ribbonSegments = Math.max(0, frames.length - 1);
        const ribbonIndices = new Uint32Array(ribbonSegments * 6);
        for (let i = 0; i < ribbonSegments; i += 1) {
          const a = i * 2;
          const offset = i * 6;
          ribbonIndices[offset] = a;
          ribbonIndices[offset + 1] = a + 1;
          ribbonIndices[offset + 2] = a + 2;
          ribbonIndices[offset + 3] = a + 1;
          ribbonIndices[offset + 4] = a + 3;
          ribbonIndices[offset + 5] = a + 2;
        }
        const ribbonGeometry = new THREE.BufferGeometry();
        ribbonGeometry.setAttribute("position", new THREE.BufferAttribute(ribbonPositions, 3));
        ribbonGeometry.setIndex(new THREE.BufferAttribute(ribbonIndices, 1));
        const ribbonMaterial = new THREE.MeshBasicMaterial({
          color: 0x5ec8ff,
          transparent: true,
          opacity: 0.45,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const ribbon = new THREE.Mesh(ribbonGeometry, ribbonMaterial);
        scene.add(ribbon);

        const labelNodes: HTMLDivElement[] = [];
        const placeLabel = (text: string, x: number, y: number, z: number) => {
          const el = document.createElement("div");
          el.textContent = text;
          el.className = "rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs text-fg";
          labelNodes.push(el);
          const object = new labelMod.CSS2DObject(el);
          object.position.set(x, y, z);
          scene.add(object);
        };
        const last = Math.max(0, frames.length - 1);
        placeLabel(frames[0].altitudeM < 1000 ? "Liftoff" : "Start", corridor.positions[0], corridor.positions[1], corridor.positions[2]);
        placeLabel(
          frames[last].impactFlag === "nominal" ? "Touchdown" : frames[last].impactFlag === "RUD" ? "Impact" : "End",
          corridor.positions[last * 3],
          corridor.positions[last * 3 + 1],
          corridor.positions[last * 3 + 2],
        );
        for (const event of events) {
          if (event.index <= 0 || event.index >= last || event.index >= frames.length) continue;
          placeLabel(
            event.short,
            corridor.positions[event.index * 3],
            corridor.positions[event.index * 3 + 1],
            corridor.positions[event.index * 3 + 2],
          );
        }

        const box = new THREE.Box3().setFromArray(corridor.positions);
        const focus = box.getCenter(new THREE.Vector3());
        const planetCentre = new THREE.Vector3(-corridor.originX, -corridor.originY, -corridor.originZ);
        const defaultMin = Math.max(corridor.radiusM * 0.002, corridor.spanM * 0.05);
        const maxDistance = corridor.radiusM * 4;
        camera.position.set(focus.x + corridor.spanM * 0.85, focus.y + corridor.spanM * 0.2, focus.z + corridor.spanM);
        camera.up.set(0, 1, 0);
        camera.lookAt(focus);

        const perfOn = new URLSearchParams(window.location.search).get("perf") === "1";
        let perfEl: HTMLDivElement | null = null;
        if (perfOn) {
          perfEl = document.createElement("div");
          perfEl.className = "pointer-events-none absolute bottom-3 left-3 z-10 rounded-md border border-border bg-surface/95 px-2 py-1 font-mono text-[11px] text-fg";
          host.appendChild(perfEl);
        }
        const samples: number[] = [];
        let raf = 0;
        let acceptFrames = true;
        let resize = () => {};
        const requestRender = () => {
          if (!acceptFrames || raf !== 0) return;
          raf = requestAnimationFrame(() => {
            raf = 0;
            if (!acceptFrames) return;
            const started = performance.now();
            renderer.render(scene, camera);
            const elapsed = performance.now() - started;
            labels.render(scene, camera);
            samples.push(elapsed);
            if (samples.length > 30) samples.shift();
            if (samples.length === 30) {
              let sum = 0;
              for (const sample of samples) sum += sample;
              if (sum / 30 > 12 && ratio > 1) {
                const next = ratio > 1.5 ? 1.5 : ratio > 1.25 ? 1.25 : 1;
                if (next < ratio) {
                  ratio = next;
                  renderer.setPixelRatio(ratio);
                  samples.length = 0;
                  resize();
                }
              }
            }
            if (perfEl) {
              let sum = 0;
              for (const sample of samples) sum += sample;
              const average = samples.length ? sum / samples.length : elapsed;
              const info = renderer.info.render;
              perfEl.textContent = `${average.toFixed(1)} ms · ${ratio.toFixed(2)}x · ${info.calls} calls · ${info.triangles} tris`;
            }
          });
        };
        let controls = new orbitMod.OrbitControls(camera, renderer.domElement);
        let activeMin = defaultMin;
        let mode: CameraMode = "overview";
        let playIndex = 0;
        let tracking = false;
        const overviewPosition = new THREE.Vector3();
        const overviewTarget = new THREE.Vector3();
        const point = new THREE.Vector3();
        const up = new THREE.Vector3();
        const track = new THREE.Vector3();
        const horizontal = new THREE.Vector3();
        const side = new THREE.Vector3();
        const scratch = new THREE.Vector3();
        const bodyForward = new THREE.Vector3();
        const delta = new THREE.Vector3();
        const offset = new THREE.Vector3();
        const upNow = new THREE.Vector3();
        const turn = new THREE.Quaternion();
        const DEG = Math.PI / 180;

        const rebuildControls = () => {
          const position = camera.position.clone();
          const target = controls.target.clone();
          controls.removeEventListener("change", requestRender);
          controls.dispose();
          controls = new orbitMod.OrbitControls(camera, renderer.domElement);
          controls.enableDamping = false;
          controls.rotateSpeed = coarsePointer ? 0.6 : 1;
          controls.minDistance = activeMin;
          controls.maxDistance = maxDistance;
          controls.target.copy(target);
          controls.addEventListener("change", requestRender);
          camera.position.copy(position);
          controls.update();
        };

        controls.enableDamping = false;
        controls.rotateSpeed = coarsePointer ? 0.6 : 1;
        controls.minDistance = defaultMin;
        controls.maxDistance = maxDistance;
        controls.target.copy(focus);
        controls.addEventListener("change", requestRender);
        const onPointer = () => {
          coarsePointer = pointerQuery.matches;
          controls.rotateSpeed = coarsePointer ? 0.6 : 1;
        };
        pointerQuery.addEventListener("change", onPointer);
        controls.update();
        overviewPosition.copy(camera.position);
        overviewTarget.copy(controls.target);

        const perpendicular = (normal: typeof up, out: typeof up) => {
          scratch.set(Math.abs(normal.x) < 0.9 ? 1 : 0, Math.abs(normal.x) < 0.9 ? 0 : 1, 0);
          return out.copy(scratch).cross(normal).normalize();
        };
        const horizontalOf = (vector: typeof up, normal: typeof up, out: typeof up) => {
          out.copy(vector).addScaledVector(normal, -vector.dot(normal));
          if (out.lengthSq() < 1e-8) return null;
          return out.normalize();
        };
        const basis = (index: number) => {
          const i = Math.max(0, Math.min(last, index));
          point.set(corridor.positions[i * 3], corridor.positions[i * 3 + 1], corridor.positions[i * 3 + 2]);
          up.copy(point).sub(planetCentre);
          if (up.lengthSq() < 1e-8) up.set(0, 1, 0);
          else up.normalize();
          const prev = Math.max(0, i - 1);
          const next = Math.min(last, i + 1);
          track.set(
            corridor.positions[next * 3] - corridor.positions[prev * 3],
            corridor.positions[next * 3 + 1] - corridor.positions[prev * 3 + 1],
            corridor.positions[next * 3 + 2] - corridor.positions[prev * 3 + 2],
          );
          if (track.lengthSq() < 1e-8) {
            bodyForward.set(0, 1, 0).applyQuaternion(glyph.quaternion);
            if (!horizontalOf(bodyForward, up, track)) perpendicular(up, track);
          } else {
            track.normalize();
          }
          if (!horizontalOf(track, up, horizontal)) {
            bodyForward.set(0, 1, 0).applyQuaternion(glyph.quaternion);
            if (!horizontalOf(bodyForward, up, horizontal)) perpendicular(up, horizontal);
          }
          side.crossVectors(up, horizontal);
          if (side.lengthSq() < 1e-8) perpendicular(up, side);
          else side.normalize();
        };
        const chasePose = () => {
          controls.target.copy(point);
          camera.position.copy(point).addScaledVector(horizontal, -8 * length).addScaledVector(up, 3 * length);
        };
        const horizonPose = () => {
          controls.target.copy(point);
          camera.position.copy(point).addScaledVector(side, 10 * length).addScaledVector(up, 1.5 * length);
        };
        const applyMode = (next: CameraMode) => {
          if (mode === "horizon" && next !== "horizon") {
            camera.up.set(0, 1, 0);
            activeMin = defaultMin;
            rebuildControls();
          }
          mode = next;
          if (next === "overview") {
            activeMin = defaultMin;
            controls.minDistance = activeMin;
            camera.position.copy(overviewPosition);
            controls.target.copy(overviewTarget);
            controls.update();
          } else if (next === "chase") {
            activeMin = 1.5 * length;
            controls.minDistance = activeMin;
            basis(playIndex);
            chasePose();
            controls.update();
          } else {
            activeMin = defaultMin;
            basis(playIndex);
            camera.up.copy(up);
            horizonPose();
            rebuildControls();
          }
          tracking = true;
          requestRender();
        };

        const maxThrust = frames.reduce((peak, sample) => Math.max(peak, sample.thrustN), 0);
        const attitude = new THREE.Quaternion();
        const setPlayhead = (index: number) => {
          const clamped = Math.max(0, Math.min(last, index));
          playIndex = clamped;
          const sample = frames[clamped];
          glyph.position.set(corridor.positions[clamped * 3], corridor.positions[clamped * 3 + 1], corridor.positions[clamped * 3 + 2]);
          attitude.set(sample.quaternionX, sample.quaternionY, sample.quaternionZ, sample.quaternionW);
          glyph.quaternion.copy(attitude);
          plumePivot.rotation.z = -sample.gimbalRad;
          plumeScale.scale.y = maxThrust > 0 ? sample.thrustN / maxThrust : 0;
          plumePivot.visible = sample.thrustN > 0;
          flown.geometry.instanceCount = clamped;
          let ribbonStart = clamped;
          const windowStart = sample.timeS - 30;
          while (ribbonStart > 0 && frames[ribbonStart - 1].timeS >= windowStart) ribbonStart -= 1;
          ribbonGeometry.setDrawRange(ribbonStart * 6, Math.max(0, clamped - ribbonStart) * 6);
          if (tracking && (mode === "chase" || mode === "horizon")) {
            basis(clamped);
            upNow.copy(up);
            delta.copy(point).sub(controls.target);
            controls.target.add(delta);
            camera.position.add(delta);
            if (mode === "horizon") {
              const drift = Math.acos(Math.min(1, Math.max(-1, camera.up.dot(upNow))));
              if (drift > DEG) {
                turn.setFromUnitVectors(camera.up, upNow);
                offset.copy(camera.position).sub(controls.target).applyQuaternion(turn);
                camera.up.copy(upNow);
                camera.position.copy(controls.target).add(offset);
                rebuildControls();
              } else {
                controls.update();
              }
            } else {
              controls.update();
            }
          }
          requestRender();
        };
        playheadRef.current = setPlayhead;
        setCameraModeRef.current = applyMode;

        resize = () => {
          const nextWidth = Math.max(1, host.clientWidth);
          const nextHeight = Math.max(1, host.clientHeight);
          camera.aspect = nextWidth / nextHeight;
          camera.updateProjectionMatrix();
          renderer.setSize(nextWidth, nextHeight, false);
          labels.setSize(nextWidth, nextHeight);
          material.resolution.set(nextWidth, nextHeight);
          flownMaterial.resolution.set(nextWidth, nextHeight);
          requestRender();
        };
        const onContextLost = (event: Event) => {
          event.preventDefault();
          acceptFrames = false;
          if (raf) cancelAnimationFrame(raf);
          raf = 0;
          setPaused(true);
        };
        const onContextRestored = () => {
          setSceneKey((key) => key + 1);
        };
        renderer.domElement.addEventListener("webglcontextlost", onContextLost);
        renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);
        const observer = new ResizeObserver(resize);
        observer.observe(host);
        setPlayhead(indexRef.current);
        applyMode(cameraModeRef.current);

        let disposed = false;
        dispose = () => {
          if (disposed) return;
          disposed = true;
          acceptFrames = false;
          if (raf) cancelAnimationFrame(raf);
          raf = 0;
          playheadRef.current = null;
          setCameraModeRef.current = null;
          observer.disconnect();
          pointerQuery.removeEventListener("change", onPointer);
          renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
          renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
          controls.removeEventListener("change", requestRender);
          controls.dispose();
          perfEl?.remove();
          geometry.dispose();
          material.dispose();
          flownGeometry.dispose();
          flownMaterial.dispose();
          bodyGeometry.dispose();
          noseGeometry.dispose();
          glyphMaterial.dispose();
          plumeGeometry.dispose();
          plumeMaterial.dispose();
          ribbonGeometry.dispose();
          ribbonMaterial.dispose();
          planetGeometry.dispose();
          planetMaterial.dispose();
          for (const node of labelNodes) node.remove();
          renderer.dispose();
          renderer.forceContextLoss();
          renderer.domElement.remove();
          labels.domElement.remove();
        };
        if (!alive) dispose();
      } catch {
        if (alive) setFailed(true);
      }
    })();

    return () => {
      alive = false;
      setCameraModeRef.current = null;
      dispose();
    };
  }, [body, corridor, events, frames, sceneKey]);

  useEffect(() => {
    playheadRef.current?.(frameIndex);
  }, [frameIndex]);

  return (
    <section
      className={`relative mt-5 overflow-hidden rounded-md border border-border bg-bg ${coarse ? "h-[55svh] max-h-[480px] min-h-80" : "h-[70vh] min-h-96"}`}
      aria-label={`${bodyName} trajectory`}
    >
      <div ref={hostRef} className="absolute inset-0 touch-none" />
      <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-col items-start gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-full rounded-md border border-border bg-surface/95 px-3 py-2">
          <div className="text-xs tracking-widest text-muted uppercase">God mode</div>
          <div className="mt-1 font-mono text-sm text-fg">
            {bodyName}
            {corridor ? ` · ${formatScale(corridor.altitudeScale)}` : ""}
          </div>
          <div className="mt-1 text-xs text-muted">{(coarse ? COARSE_HINT : CAMERA_HINT)[cameraMode]}</div>
          {failed ? <div className="mt-1 text-xs text-primary">Scene failed to start.</div> : null}
        </div>
        <div className="pointer-events-auto flex overflow-hidden rounded-md border border-border bg-surface/95" role="group" aria-label="Camera">
          {(["overview", "chase", "horizon"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={cameraMode === mode}
              onClick={() => {
                cameraModeRef.current = mode;
                setCameraMode(mode);
                setCameraModeRef.current?.(mode);
              }}
              className={`min-h-9 px-3 text-xs tracking-wide ${cameraMode === mode ? "bg-primary text-bg" : "text-fg"}`}
            >
              {mode === "overview" ? "Overview" : mode === "chase" ? "Chase" : "Horizon"}
            </button>
          ))}
        </div>
      </div>
      {paused ? (
        <button
          type="button"
          className="absolute inset-0 z-20 flex items-center justify-center bg-bg/80 px-6 text-center text-sm text-fg"
          onClick={() => {
            setPaused(false);
            setSceneKey((key) => key + 1);
          }}
        >
          3D view paused. Tap to restart.
        </button>
      ) : null}
    </section>
  );
}
