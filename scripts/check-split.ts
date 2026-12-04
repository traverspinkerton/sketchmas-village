import assert from "node:assert/strict";
import { splitMaskComponents } from "../src/cutout.ts";
import { allocateSpawnSpots } from "../src/batch.ts";

function makeMask(w: number, h: number): Uint8Array {
  return new Uint8Array(w * h);
}

function drawRect(mask: Uint8Array, w: number, x0: number, y0: number, rw: number, rh: number) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      mask[y * w + x] = 1;
    }
  }
}

function drawCircle(mask: Uint8Array, w: number, h: number, cx: number, cy: number, r: number) {
  for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) mask[y * w + x] = 1;
    }
  }
}

// 1. 4 separated blobs in a 2x2 grid -> 4 components in reading order + padded crops
{
  const w = 600, h = 480;
  const m = makeMask(w, h);
  drawCircle(m, w, h, 140, 120, 48); // top-left
  drawCircle(m, w, h, 450, 110, 44); // top-right (slightly higher, still row 1)
  drawCircle(m, w, h, 150, 350, 46); // bottom-left
  drawCircle(m, w, h, 460, 360, 50); // bottom-right
  // Tiny specks that must be ignored
  drawRect(m, w, 300, 240, 5, 5);
  drawRect(m, w, 20, 20, 4, 4);
  drawRect(m, w, 580, 460, 3, 3);

  const comps = splitMaskComponents(m, w, h);
  assert.equal(comps.length, 4, `expected 4 blobs, got ${comps.length}`);

  // Reading order: top-left, top-right, bottom-left, bottom-right
  assert.ok(comps[0]!.bbox.x < 200 && comps[0]!.bbox.y < 200, "first should be top-left");
  assert.ok(comps[1]!.bbox.x > 350 && comps[1]!.bbox.y < 200, "second should be top-right");
  assert.ok(comps[2]!.bbox.x < 200 && comps[2]!.bbox.y > 250, "third should be bottom-left");
  assert.ok(comps[3]!.bbox.x > 350 && comps[3]!.bbox.y > 250, "fourth should be bottom-right");

  // Padding check
  for (const c of comps) {
    assert.ok(c.crop.x < c.bbox.x && c.crop.y < c.bbox.y, "crop should include top-left padding");
    assert.ok(c.crop.x + c.crop.w > c.bbox.x + c.bbox.w, "crop should include right padding");
    assert.ok(c.crop.y + c.crop.h > c.bbox.y + c.bbox.h, "crop should include bottom padding");
  }
  console.log("PASS 1: 4 blobs in 2x2 grid + speck rejection + reading order + padding");
}

// 2. Balloon + detached string stays merged as 1 drawing, while a separate drawing stays separate
{
  const w = 600, h = 480;
  const m = makeMask(w, h);
  // Balloon on the left
  drawCircle(m, w, h, 150, 160, 55);
  // Detached string 15px below the balloon (small part within smallAttachDist ~23px)
  drawRect(m, w, 148, 230, 5, 70);
  // Separate drawing on the right
  drawCircle(m, w, h, 440, 240, 55);

  const comps = splitMaskComponents(m, w, h);
  assert.equal(comps.length, 2, `expected 2 drawings (balloon+string and circle), got ${comps.length}`);
  assert.ok(comps[0]!.bbox.h > 150, "balloon component should include detached string");
  console.log("PASS 2: detached balloon string merged with balloon; separate drawing kept distinct");
}

// 3. Open-outline face with detached eyes & mouth inside bbox -> merged into 1 drawing
{
  const w = 500, h = 500;
  const m = makeMask(w, h);
  // Large C-shaped head outline (top, left, bottom bars; open on right)
  drawRect(m, w, 120, 100, 220, 16);
  drawRect(m, w, 120, 100, 16, 220);
  drawRect(m, w, 120, 304, 220, 16);
  // Eyes and mouth floating inside
  drawCircle(m, w, h, 200, 180, 12);
  drawCircle(m, w, h, 270, 180, 12);
  drawRect(m, w, 195, 245, 80, 12);

  const comps = splitMaskComponents(m, w, h);
  assert.equal(comps.length, 1, `expected 1 merged face drawing, got ${comps.length}`);
  console.log("PASS 3: detached facial features enclosed inside open outline merged into 1 drawing");
}

// 4. Small speck halfway between two separate drawings does NOT bridge them together
{
  const w = 600, h = 400;
  const m = makeMask(w, h);
  drawCircle(m, w, h, 150, 200, 50); // right edge x=200
  drawCircle(m, w, h, 290, 200, 50); // left edge x=240 (gap = 40px)
  // Put a small speck at x=218..223 (18px from left circle, 17px from right circle)
  drawRect(m, w, 218, 197, 6, 6);

  const comps = splitMaskComponents(m, w, h);
  assert.equal(comps.length, 2, `speck between two drawings must not bridge them; got ${comps.length}`);
  console.log("PASS 4: small speck between two drawings does not bridge them");
}

// 5. Sibling exclusion mask protects nearby drawings inside padded crop
{
  const w = 600, h = 400;
  const m = makeMask(w, h);
  drawRect(m, w, 100, 120, 110, 140); // right edge x=209, pad=21 -> cx1=230
  drawRect(m, w, 225, 120, 110, 140); // left edge x=225 (gap=16px > mergeDist=10, overlaps padded crop!)

  const comps = splitMaskComponents(m, w, h);
  assert.equal(comps.length, 2, `expected 2 closely-spaced drawings, got ${comps.length}`);
  let overlapCount = 0;
  let excludedCount = 0;
  for (let i = 0; i < comps[0]!.mask.length; i++) {
    if (comps[0]!.excluded[i]) excludedCount++;
    if (comps[0]!.mask[i] && comps[0]!.excluded[i]) overlapCount++;
  }
  assert.ok(excludedCount > 0, "sibling pixels inside padded crop should be marked excluded");
  assert.equal(overlapCount, 0, "excluded mask must never overlap own component mask");
  console.log("PASS 5: sibling exclusion mask isolates neighbors without clipping own drawing");
}

// 6. Spawn spot allocation spreads batch out in front of player without collisions
{
  const spots = allocateSpawnSpots(
    {
      playerX: 0,
      playerZ: 12,
      yaw: 0,
      worldRadius: 45,
      pond: { x: 14, z: -6, r: 6 },
      colliders: [{ x: 0, z: 6, r: 1.5 }],
    },
    10,
  );
  assert.equal(spots.length, 10, "expected 10 spawn spots");
  for (let i = 0; i < spots.length; i++) {
    const a = spots[i]!;
    assert.ok(Math.hypot(a.x, a.z) < 43, "spot inside world radius");
    assert.ok(Math.hypot(a.x - 14, a.z + 6) > 6.5, "spot outside pond");
    assert.ok(Math.hypot(a.x, a.z - 6) >= 2.5, "spot outside collider");
    for (let j = i + 1; j < spots.length; j++) {
      const b = spots[j]!;
      assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= 1.9, "batch spots should be spread apart");
    }
  }
  console.log("PASS 6: allocateSpawnSpots spreads 10 creatures cleanly without collisions");
}

console.log("\nAll component-splitting & spawn-spread checks passed!");
