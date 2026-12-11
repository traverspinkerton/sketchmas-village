import { WORLD_RADIUS, type Collider } from "./world.ts";

export interface Waypoint { x: number; z: number }

const CELL = 0.65;
const HALF = Math.ceil(WORLD_RADIUS / CELL);
const SIZE = HALF * 2 + 1;
const COUNT = SIZE * SIZE;
const coord = (i: number) => (i - HALF) * CELL;
const point = (i: number): Waypoint => ({ x: coord(i % SIZE), z: coord(Math.floor(i / SIZE)) });
const cell = (x: number, z: number) => Math.round(x / CELL) + HALF + (Math.round(z / CELL) + HALF) * SIZE;

// Keep a little extra room for a moving character to round corners.
export const PLAYER_RADIUS = 0.45;
const CLEARANCE = PLAYER_RADIUS + 0.21;

function visible(a: Waypoint, b: Waypoint, props: Collider[]) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const lengthSq = dx * dx + dz * dz || 1;
  for (const c of props) {
    const ax = c.x - a.x, az = c.z - a.z;
    const u = Math.min(1, (ax * dx + az * dz) / lengthSq);
    if (u <= 0) continue; // Can always move away from a prop we're touching.
    if ((ax - u * dx) ** 2 + (az - u * dz) ** 2 < (c.r + CLEARANCE) ** 2) return false;
  }
  return true;
}

/** Rasterize circles once per world. The scene's static colliders never move. */
export class WalkRoute {
  private blocked = new Uint8Array(COUNT);
  private cost = new Float32Array(COUNT);
  private from = new Int32Array(COUNT);

  constructor(private props: Collider[]) {
    for (let z = 0; z < SIZE; z++) {
      for (let x = 0; x < SIZE; x++) {
        if (coord(x) ** 2 + coord(z) ** 2 >= WORLD_RADIUS ** 2) this.blocked[x + z * SIZE] = 1;
      }
    }
    for (const c of props) {
      const r = c.r + CLEARANCE;
      const x0 = Math.max(0, Math.ceil((c.x - r) / CELL) + HALF);
      const z0 = Math.max(0, Math.ceil((c.z - r) / CELL) + HALF);
      for (let z = z0; z < SIZE && coord(z) <= c.z + r; z++) {
        for (let x = x0; x < SIZE && coord(x) <= c.x + r; x++) {
          if ((coord(x) - c.x) ** 2 + (coord(z) - c.z) ** 2 < r * r) this.blocked[x + z * SIZE] = 1;
        }
      }
    }
  }

  /** A* with straight-line shortcuts. A tap inside a building stops at the nearest reachable spot. */
  find(start: Waypoint, goal: Waypoint): Waypoint[] {
    if (visible(start, goal, this.props)) return [goal];
    const { cost, from, blocked } = this;
    cost.fill(Infinity);
    const first = cell(start.x, start.z);
    const target = cell(goal.x, goal.z);
    cost[first] = 0;
    from[first] = -1;
    let best = first;
    let distance = Infinity;
    const open: { index: number; score: number }[] = [{ index: first, score: 0 }];
    while (open.length) {
      const { index } = open.pop()!;
      const here = point(index);
      const d = Math.hypot(goal.x - here.x, goal.z - here.z);
      if (d < distance) {
        distance = d;
        best = index;
      }
      if (index === target) break;
      for (let v = -1; v <= 1; v++) {
        for (let u = -1; u <= 1; u++) {
          const next = index + u + v * SIZE;
          if (next < 0 || next >= COUNT || blocked[next]) continue;
          if (u && v && (blocked[index + u] || blocked[index + v * SIZE])) continue;
          const step = cost[index]! + (u && v ? Math.SQRT2 : 1);
          if (step >= cost[next]! - 0.0001) continue;
          cost[next] = step;
          from[next] = index;
          const score = step + Math.hypot(goal.x - here.x - u * CELL, goal.z - here.z - v * CELL) / CELL;
          // Ordered frontier, smallest score at the end.
          let lo = 0, hi = open.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (open[mid]!.score > score) lo = mid + 1;
            else hi = mid;
          }
          open.splice(lo, 0, { index: next, score });
        }
      }
    }

    const back: Waypoint[] = [];
    if (best === target && visible(point(best), goal, this.props)) back.push(goal);
    for (let i = best; i !== first; i = from[i]!) back.push(point(i));
    const route: Waypoint[] = [];
    for (let i = back.length - 1; i >= 0; i--) {
      const anchor = route.at(-1) ?? start;
      while (i > 0 && visible(anchor, back[i - 1]!, this.props)) i--;
      route.push(back[i]!);
    }
    return route;
  }
}
