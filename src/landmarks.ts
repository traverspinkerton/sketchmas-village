import * as THREE from "three";
import type { Theme } from "./theme.ts";
import { at, box, merged, paint, star } from "./village-geometry.ts";

const cream = "#fff1c5";
const brass = "#ffb428";
const wood = "#914629";
const colors = ["#ff4754", "#ffb422", "#1cbea0", "#2488f9", "#a872ef"];

/** The mill's front is +Z. Its sails turn independently around the brass pin. */
export function mill(theme: Theme) {
  const trim = theme.id === "halloween" ? "#7c4697" : "#d73849";
  const body: THREE.BufferGeometry[] = [];
  const ring = (color: string, rTop: number, rBottom: number, h: number, y: number) =>
    body.push(paint(at(new THREE.CylinderGeometry(rTop, rBottom, h, 16), 0, y, 0), color));
  ring(cream, 1.62, 2.72, 8.5, 3.75);
  ring(wood, 2.75, 2.9, 0.96, 0.02);
  ring(trim, 2.61, 2.71, 0.42, 0.68);
  ring(wood, 2.4, 2.48, 0.3, 3.38);
  ring(brass, 2.5, 2.5, 0.12, 3.52);
  ring(wood, 2.28, 2.22, 0.5, 7.77);
  ring(brass, 2.32, 2.32, 0.14, 7.65);
  ring(trim, 0.24, 2.6, 3.4, 9.68);
  if (theme.snowCaps) ring("#f8faff", 0.2, 1.96, 2.5, 10.26);
  ring(brass, 0.08, 0.12, 1.24, 11.82);
  body.push(paint(at(star(0.58, 0.18), 0, 12.37, 0), brass));
  for (let i = 0; i < 8; i++) {
    const panel = [
      box(wood, 0.85, 1.4, 0.26, 0, 5.58, 1.97, 0.12),
      box("#ffcf57", 0.61, 1.14, 0.16, 0, 5.57, 2.08),
      box(wood, 0.64, 0.1, 0.08, 0, 5.58, 2.16),
      box(wood, 0.09, 1.15, 0.08, 0, 5.58, 2.16),
      box(trim, 1.0, 0.16, 0.36, 0, 4.86, 2.12),
    ];
    if (i % 4 === 0) {
      panel.push(
        box(wood, 1.68, 2.7, 0.42, 0, 1.29, 2.39, 0.18),
        box(trim, 1.36, 2.4, 0.29, 0, 1.26, 2.56, 0.12),
        paint(at(star(0.32, 0.06), 0, 1.87, 2.72), brass),
        paint(at(new THREE.SphereGeometry(0.12, 8, 5), 0.46, 1.04, 2.72), brass),
      );
    } else {
      panel.push(box(wood, 0.17, 2.42, 0.28, 0, 2, 2.52).rotateX(-0.10).translate(0, -0.24, 0.19));
    }
    body.push(merged(panel).rotateY(i * Math.PI / 4));
  }

  const sails: THREE.BufferGeometry[] = [
    paint(at(new THREE.CylinderGeometry(0.55, 0.56, 1.4, 14), 0, 0, -0.45, 0, Math.PI / 2), wood),
    paint(at(new THREE.SphereGeometry(0.54, 10, 6), 0, 0, 0.32), brass),
  ];
  for (let i = 0; i < 4; i++) {
    const arm = [
      box(wood, 0.2, 4.36, 0.22, 0, 2.12, 0),
      box(cream, 1.11, 3.06, 0.12, 0.58, 2.83, 0, 0.06),
      box(colors[i]!, 0.96, 2.86, 0.14, 0.58, 2.84, 0, 0.05),
    ];
    for (let j = 0; j < 5; j++) arm.push(box(cream, 1.16, 0.09, 0.17, 0.56, 1.42 + j * 0.7, 0));
    sails.push(merged(arm).rotateZ(i * Math.PI / 2));
  }
  return { body: merged(body), sails: merged(sails) };
}

/** A tiny striped pencil tin and three chunky pencils, sized for the villagers. */
export function coloredPencils(accent: string) {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const h = i === 1 ? 2.95 : 2.32 - 0.2 * i;
    const color = [accent, "#ffbd23", "#25a3ea"][i]!;
    const pencil = [
      paint(at(new THREE.CylinderGeometry(0.18, 0.18, h, 6), 0, h / 2, 0), color),
      paint(at(new THREE.CylinderGeometry(0.067, 0.18, 0.32, 6), 0, h + 0.16, 0), "#ffcf92"),
      paint(at(new THREE.ConeGeometry(0.067, 0.18, 6), 0, h + 0.41, 0), color),
    ];
    parts.push(merged(pencil).rotateZ((1 - i) * 0.22).translate((i - 1) * 0.11, 0, i === 1 ? -0.18 : 0.1));
  }
  for (const [r, y, h, color] of [
    [0.63, 0.6, 1.26, "#2874c0"], [0.67, 1.23, 0.14, brass], [0.65, 0.1, 0.15, brass],
  ] as const) parts.push(paint(at(new THREE.CylinderGeometry(r, r, h, 14), 0, y, 0), color));
  parts.push(paint(at(star(0.36, 0.08), 0, 0.66, 0.61), cream));
  return merged(parts);
}

/** The cord and pennants share one curve so a hanging flag never floats off its cord. */
export function bunting(span: number, accent: string) {
  const anchor = (u: number) => new THREE.Vector3((u - 0.5) * span, -Math.sin(Math.PI * u) * 0.83, 0);
  const cord = new THREE.CatmullRomCurve3(Array.from({ length: 9 }, (_, i) => anchor(i / 8)));
  const parts = [paint(new THREE.TubeGeometry(cord, 16, 0.035, 4, false), wood)];
  const shape = new THREE.Shape();
  shape.moveTo(-0.43, 0);
  shape.lineTo(0, -0.7);
  shape.lineTo(0.43, 0);
  shape.closePath();
  const palette = [accent, cream, ...colors];
  for (let i = 1; i < 11; i++) {
    const u = i / 11;
    const point = anchor(u);
    const slope = Math.atan(-0.83 * Math.PI * Math.cos(Math.PI * u) / span);
    const flag = new THREE.ExtrudeGeometry(shape, { depth: 0.035, bevelEnabled: false });
    parts.push(paint(at(flag, point.x, point.y, 0, 0, 0.22 * Math.sin(i), slope), palette[i % palette.length]!));
  }
  return merged(parts);
}

/** Folded from four paper facets, with its nose along +Z. */
export function plane() {
  const panels: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const fold = new THREE.Vector3(0, -0.42, -0.82);
    const tail = new THREE.Vector3(side * 0.16, 0, -0.82);
    const tip = new THREE.Vector3(0, 0, 1.15);
    const corner = new THREE.Vector3(side * 1.1, 0.22, -1);
    for (const [a, b, color] of [[fold, tail, "#50bdfb"], [tail, corner, "#fff7cf"]] as const) {
      const g = new THREE.BufferGeometry().setFromPoints([tip, a, b, b, a, tip]);
      g.computeVertexNormals();
      panels.push(paint(g, color));
    }
  }
  return merged(panels);
}
