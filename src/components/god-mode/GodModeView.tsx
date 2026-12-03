import { useEffect, useMemo, useRef, useState } from "react";
import { EARTH_RADIUS_M, MARS_RADIUS_M } from "@/physics/constants";
import type { TelemetryFrame } from "@/physics/telemetry";

const EARTH_COLOR = 0x14343d;
const MARS_COLOR = 0x8a4632;
const TRAJECTORY_COLOR = 0xe07a3d;
const CLEAR = 0x0e1110;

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
  const indexRef = useRef(frameIndex);
  const [failed, setFailed] = useState(false);
  indexRef.current = frameIndex;
  const radiusM = body === "mars" ? MARS_RADIUS_M : EARTH_RADIUS_M;
  const corridor = useMemo(() => buildCorridor(frames, radiusM), [frames, radiusM]);
  const bodyName = body === "mars" ? "Mars" : "Earth";

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !corridor) return;
    let alive = true;
    let dispose = () => {};
    setFailed(false);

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
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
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
        camera.position.set(focus.x + corridor.spanM * 0.85, focus.y + corridor.spanM * 0.2, focus.z + corridor.spanM);
        camera.up.set(0, 1, 0);
        camera.lookAt(focus);

        const controls = new orbitMod.OrbitControls(camera, renderer.domElement);
        controls.target.copy(focus);
        controls.enableDamping = false;
        controls.minDistance = Math.max(corridor.radiusM * 0.002, corridor.spanM * 0.05);
        controls.maxDistance = corridor.radiusM * 4;
        controls.update();

        const render = () => {
          renderer.render(scene, camera);
          labels.render(scene, camera);
        };
        const maxThrust = frames.reduce((peak, sample) => Math.max(peak, sample.thrustN), 0);
        const attitude = new THREE.Quaternion();
        const setPlayhead = (index: number) => {
          const clamped = Math.max(0, Math.min(last, index));
          const sample = frames[clamped];
          glyph.position.set(corridor.positions[clamped * 3], corridor.positions[clamped * 3 + 1], corridor.positions[clamped * 3 + 2]);
          attitude.set(sample.quaternionX, sample.quaternionY, sample.quaternionZ, sample.quaternionW);
          glyph.quaternion.copy(attitude);
          plumePivot.rotation.z = -sample.gimbalRad;
          plumeScale.scale.y = maxThrust > 0 ? sample.thrustN / maxThrust : 0;
          plumePivot.visible = sample.thrustN > 0;
          flown.geometry.instanceCount = clamped;
          let start = clamped;
          const windowStart = sample.timeS - 30;
          while (start > 0 && frames[start - 1].timeS >= windowStart) start -= 1;
          ribbonGeometry.setDrawRange(start * 6, Math.max(0, clamped - start) * 6);
          render();
        };
        playheadRef.current = setPlayhead;
        controls.addEventListener("change", render);

        const resize = () => {
          const nextWidth = Math.max(1, host.clientWidth);
          const nextHeight = Math.max(1, host.clientHeight);
          camera.aspect = nextWidth / nextHeight;
          camera.updateProjectionMatrix();
          renderer.setSize(nextWidth, nextHeight, false);
          labels.setSize(nextWidth, nextHeight);
          material.resolution.set(nextWidth, nextHeight);
          flownMaterial.resolution.set(nextWidth, nextHeight);
          render();
        };
        const observer = new ResizeObserver(resize);
        observer.observe(host);
        setPlayhead(indexRef.current);

        let disposed = false;
        dispose = () => {
          if (disposed) return;
          disposed = true;
          playheadRef.current = null;
          observer.disconnect();
          controls.removeEventListener("change", render);
          controls.dispose();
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
      dispose();
    };
  }, [body, corridor, events, frames]);

  useEffect(() => {
    playheadRef.current?.(frameIndex);
  }, [frameIndex]);

  return (
    <section className="relative mt-5 h-[70vh] min-h-96 overflow-hidden rounded-md border border-border bg-bg" aria-label={`${bodyName} trajectory`}>
      <div ref={hostRef} className="absolute inset-0 touch-none" />
      <div className="pointer-events-none absolute top-3 left-3 rounded-md border border-border bg-surface/95 px-3 py-2">
        <div className="text-xs tracking-widest text-muted uppercase">God mode</div>
        <div className="mt-1 font-mono text-sm text-fg">
          {bodyName}
          {corridor ? ` · ${formatScale(corridor.altitudeScale)}` : ""}
        </div>
        <div className="mt-1 text-xs text-muted">Drag to orbit. Scroll to zoom.</div>
        {failed ? <div className="mt-1 text-xs text-primary">Scene failed to start.</div> : null}
      </div>
    </section>
  );
}
