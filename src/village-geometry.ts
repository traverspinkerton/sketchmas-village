import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

// All painted geometry has the same attributes, so props can be batched by material.
const _m4 = new THREE.Matrix4();
const _v3 = new THREE.Vector3();
const _s3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _col = new THREE.Color();

export function paint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, keepIndex = false): THREE.BufferGeometry {
  let g = geo;
  if (geo.index && !keepIndex) {
    g = geo.toNonIndexed();
    geo.dispose();
  }
  _col.set(color);
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  const r = _col.r, gr = _col.g, b = _col.b;
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    arr[k] = r;
    arr[k + 1] = gr;
    arr[k + 2] = b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  g.deleteAttribute("uv");
  return g;
}

export function at(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s = 1) {
  _v3.set(x, y, z);
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  _s3.set(s, s, s);
  _m4.compose(_v3, _q, _s3);
  geo.applyMatrix4(_m4);
  return geo;
}

export function merged(parts: THREE.BufferGeometry[]) {
  const out = mergeGeometries(parts, false)!;
  for (let i = 0; i < parts.length; i++) parts[i]!.dispose();
  return out;
}

export function box(color: string, w: number, h: number, d: number, x: number, y: number, z: number, radius = 0) {
  const g = radius ? new RoundedBoxGeometry(w, h, d, 1, radius) : new THREE.BoxGeometry(w, h, d);
  return paint(at(g, x, y, z), color);
}

export function star(radius: number, depth: number) {
  const outline = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
    const r = radius * (i % 2 ? 0.49 : 1);
    if (!i) outline.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else outline.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  return new THREE.ExtrudeGeometry(outline, {
    depth,
    bevelSize: radius * 0.06,
    bevelThickness: depth * 0.25,
    bevelSegments: 1,
  }).center();
}

/** A flared skirt with a rolled lip. Scallops follow the rim, leaving the tip smooth. */
export function pineTier(r: number, h: number, segments: number) {
  const profile = [
    [0, 0.02], [0.91, 0], [1, 0.065], [0.97, 0.14], [0.5, 0.49], [0.08, 0.97], [0, 1],
  ];
  const g = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x * r, y * h)), segments);
  const p = g.attributes.position!;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getX(i), p.getZ(i));
    const ripple = Math.cos(a * 4) + Math.sin(a * 3) * 0.5;
    p.setY(i, p.getY(i) + ripple * h * 0.04 * Math.hypot(p.getX(i), p.getZ(i)) / r);
  }
  g.computeVertexNormals();
  return g;
}
