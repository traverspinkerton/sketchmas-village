/** Finds clear ground for new arrivals in front of the player. */

export interface SpawnContext {
  playerX: number;
  playerZ: number;
  yaw: number;
  /** Scales how far away a single drawing lands. */
  reach?: number;
  worldRadius: number;
  pond: { x: number; z: number; r: number };
  colliders: ReadonlyArray<{ x: number; z: number; r: number }>;
}

/**
 * Finds clear spawn spots for one or more drawings in front of the player.
 * For a single drawing, preserves the original spot-in-front behaviour.
 * For a batch, fans creatures out in welcoming concentric arcs so they don't overlap.
 */
export function allocateSpawnSpots(ctx: SpawnContext, count: number): Array<{ x: number; z: number }> {
  const fx = -Math.sin(ctx.yaw);
  const fz = -Math.cos(ctx.yaw);
  const spots: Array<{ x: number; z: number }> = [];

  const worldLimitSq = (ctx.worldRadius - 2) * (ctx.worldRadius - 2);
  const pondClearSq = (ctx.pond.r + 0.6) * (ctx.pond.r + 0.6);
  const px = ctx.pond.x, pz = ctx.pond.z;
  const cols = ctx.colliders;
  const colLen = cols.length;

  const isStaticClear = (x: number, z: number) => {
    if (x * x + z * z >= worldLimitSq) return false;
    const pdx = x - px, pdz = z - pz;
    if (pdx * pdx + pdz * pdz <= pondClearSq) return false;
    for (let i = 0; i < colLen; i++) {
      const c = cols[i]!;
      const dx = c.x - x, dz = c.z - z;
      const min = c.r + 1;
      if (dx * dx + dz * dz < min * min) return false;
    }
    return true;
  };

  const isSpotFree = (x: number, z: number, minGapSq: number) => {
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i]!;
      const dx = s.x - x, dz = s.z - z;
      if (dx * dx + dz * dz < minGapSq) return false;
    }
    return true;
  };

  if (count <= 1) {
    for (const dist of [4.2, 5.2, 6.5, 8, 10, 12]) {
      for (const side of [0, 1.5, -1.5, 3, -3, 5, -5]) {
        const d = dist * (ctx.reach ?? 1);
        const x = ctx.playerX + fx * d + fz * side;
        const z = ctx.playerZ + fz * d - fx * side;
        if (isStaticClear(x, z)) return [{ x, z }];
      }
    }
    return [{ x: ctx.playerX + fx * 3, z: ctx.playerZ + fz * 3 }];
  }

  // Generate arc candidates radiating outward in front of the player, pre-filtered against static obstacles.
  const candidates: Array<{ x: number; z: number }> = [];
  const baseAngle = Math.atan2(fx, fz);
  const rings = [
    { r: 5.4, maxDeg: 62, spacing: 2.3 },
    { r: 7.8, maxDeg: 78, spacing: 2.4 },
    { r: 10.2, maxDeg: 95, spacing: 2.5 },
    { r: 12.6, maxDeg: 115, spacing: 2.5 },
    { r: 15.0, maxDeg: 140, spacing: 2.5 },
    { r: 4.0, maxDeg: 55, spacing: 2.1 },
  ];

  for (const ring of rings) {
    const stepRad = ring.spacing / ring.r;
    const maxRad = (ring.maxDeg * Math.PI) / 180;
    const halfSteps = Math.floor(maxRad / stepRad);
    // Symmetric center-out order: 0, +1, -1, +2, -2, ...
    for (let k = 0; k <= halfSteps; k++) {
      const a0 = baseAngle + k * stepRad;
      const x0 = ctx.playerX + Math.sin(a0) * ring.r;
      const z0 = ctx.playerZ + Math.cos(a0) * ring.r;
      if (isStaticClear(x0, z0)) candidates.push({ x: x0, z: z0 });
      if (k > 0) {
        const a1 = baseAngle - k * stepRad;
        const x1 = ctx.playerX + Math.sin(a1) * ring.r;
        const z1 = ctx.playerZ + Math.cos(a1) * ring.r;
        if (isStaticClear(x1, z1)) candidates.push({ x: x1, z: z1 });
      }
    }
  }

  for (const minGapSq of [4.0, 1.44]) {
    for (let i = 0; i < candidates.length; i++) {
      if (spots.length >= count) break;
      const c = candidates[i]!;
      if (isSpotFree(c.x, c.z, minGapSq)) spots.push(c);
    }
    if (spots.length >= count) break;
  }

  // Fallback if the area is unusually packed.
  while (spots.length < count) {
    const i = spots.length;
    const angle = baseAngle + ((i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 0.45);
    const r = 3.5 + Math.floor(i / 6) * 2.0;
    spots.push({
      x: Math.max(-(ctx.worldRadius - 3), Math.min(ctx.worldRadius - 3, ctx.playerX + Math.sin(angle) * r)),
      z: Math.max(-(ctx.worldRadius - 3), Math.min(ctx.worldRadius - 3, ctx.playerZ + Math.cos(angle) * r)),
    });
  }

  return spots;
}
