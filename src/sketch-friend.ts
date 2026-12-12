import { components, type Blob2D, type CutoutImage } from "./lift.ts";
import { emptyRig, type Behavior, type Rig, type RigSpot } from "./shared.ts";
import type { Newcomer } from "./magic.ts";

/** Find the child's own dots and smile on a small copy of the finished cutout.
 * Reject outlines, background, isolated specks and uneven pairs. All coordinates
 * go straight to the puppet's 0–1000 space, after the trim and border. */
export function sketchRig(cutout: CutoutImage): Rig {
  const mini = document.createElement("canvas");
  const scale = 224 / Math.max(cutout.canvas.width, cutout.canvas.height);
  const w = mini.width = Math.max(1, Math.round(cutout.canvas.width * scale));
  const h = mini.height = Math.max(1, Math.round(cutout.canvas.height * scale));
  const ctx = mini.getContext("2d")!;
  ctx.drawImage(cutout.canvas, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  const dark = new Uint8Array(w * h);
  for (let i = 0; i < dark.length; i++) {
    const p = i * 4;
    if (pixels[p + 3]! > 200 && Math.max(pixels[p]!, pixels[p + 1]!, pixels[p + 2]!) < 116) dark[i] = 1;
  }
  const rig = emptyRig();
  const spot = (b: Blob2D): RigSpot => ({
    c: [500 * (b.x0 + b.x1 + 1) / w, 500 * (b.y0 + b.y1 + 1) / h],
    w: 1000 * (b.x1 - b.x0 + 1) / w,
    h: 1000 * (b.y1 - b.y0 + 1) / h,
  });
  const marks = components(dark, w, h).blobs
    .filter((b) => b.area >= 4 && !b.touchesEdge)
    .sort((a, b) => b.area - a.area)
    .slice(0, 36).map(spot);
  const dots = marks.filter(({ c: [x, y], w, h }) =>
    y >= 100 && y <= 630 && x >= 90 && x <= 910 &&
    w <= 175 && h <= 210 && w / h >= 0.34 && w / h <= 2.2);
  let best = Infinity;
  for (const a of dots) for (const b of dots) {
    const dx = b.c[0] - a.c[0], dy = Math.abs(b.c[1] - a.c[1]);
    const ratio = a.w * a.h / (b.w * b.h);
    if (dx < 105 || dx > 610 || dy > Math.min(80, dx * 0.25) || ratio < 0.33 || ratio > 3) continue;
    const score = dy + Math.abs(a.w - b.w) + Math.abs(a.h - b.h) + Math.abs(500 - (a.c[0] + b.c[0]) / 2) * 0.4;
    if (score < best) {
      best = score;
      rig.eyes = [a, b];
    }
  }
  const [left, right] = rig.eyes;
  if (left && right) {
    const mid = (left.c[0] + right.c[0]) / 2, span = right.c[0] - left.c[0];
    const below = Math.max(left.c[1] + left.h / 2, right.c[1] + right.h / 2);
    const smile = marks.find(({ c: [x, y], w, h }) =>
      Math.abs(mid - x) < span * 0.32 && y - h / 2 > below && y - below < 245 &&
      w >= span * 0.35 && w < span * 1.6 && h < 190 && w > h * 1.3);
    if (smile) rig.mouth = { ...smile, open: false };
  }

  // Two feet separated by open air near the bottom of the silhouette.
  function feetAt(y: number) {
    const runs: number[] = [];
    for (let x = 0; x < w;) {
      if (pixels[(y * w + x) * 4 + 3]! < 150) { x++; continue; }
      const start = x++;
      while (x < w && pixels[(y * w + x) * 4 + 3]! >= 150) x++;
      if (x - start >= 3) runs.push((start + x) * 500 / w);
    }
    return runs;
  }
  const feet = feetAt(Math.floor(h * 0.89));
  const shins = feetAt(Math.floor(h * 0.79));
  if (feet.length === 2 && shins.length === 2 && feet[1]! - feet[0]! > 120 &&
      feet.every((x, i) => Math.abs(x - shins[i]!) < 125)) {
    rig.legs = feet.map((x, i) => ({ from: [shins[i]!, 695], to: [x, 932] }));
  }
  return rig;
}

const motions: Record<Behavior, { label: string; greeting: string }> = {
  hopper: { label: "Hop", greeting: "Boing! Can you jump as high as me?" },
  walker: { label: "Walk", greeting: "Race you to the next tree!" },
  flyer: { label: "Fly", greeting: "Look up! I can see your whole village!" },
  vehicle: { label: "Drive", greeting: "Beep beep! One more lap around the village?" },
  still: { label: "Stay", greeting: "I found my favorite spot. Come visit me!" },
};

export type Friend = Newcomer & { identity: NonNullable<Newcomer["identity"]> };

export function makeFriend(cutout: CutoutImage, paper: HTMLCanvasElement, artist: string): Friend {
  const rig = sketchRig(cutout);
  const behavior = rig.legs.length ? "walker" : "hopper";
  const names = ["Jellybean", "Pudding", "Waffles", "Sprinkles", "Pebble", "Toast", "Pogo", "Mochi", "Pickle", "Noodle", "Pompom", "Dumpling"];
  return {
    cutout, rig, paper, artist, friend: false,
    identity: {
      kind: "doodle", name: names[Math.floor(Math.random() * names.length)]!,
      behavior, size: 1.7, facing: "front", alive: true, hasEyes: !!rig.eyes.length,
      greeting: motions[behavior].greeting,
    },
  };
}

/** The same editor works for a sketch and for a rescued photo. Nothing is
 * uploaded by this panel until the player chooses Bring to life. */
export function setupFriendStudio() {
  const dialog = document.querySelector<HTMLDialogElement>("#friend-studio")!;
  const preview = dialog.querySelector<HTMLCanvasElement>("canvas")!;
  const name = dialog.querySelector<HTMLInputElement>("#friend-name")!;
  const eyes = dialog.querySelector<HTMLInputElement>("#friend-eyes")!;
  const menu = dialog.querySelector<HTMLElement>(".friend-motions")!;
  let motion: Behavior;
  const options = new Map<Behavior, HTMLButtonElement>();
  function select(next: Behavior) {
    motion = next;
    preview.dataset.motion = next;
    for (const [id, btn] of options) btn.setAttribute("aria-pressed", String(id === motion));
  }
  for (const id of Object.keys(motions) as Behavior[]) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = motions[id].label;
    btn.onclick = () => select(id);
    options.set(id, btn);
    menu.append(btn);
  }
  return (friend: Friend, send: (friend: Friend) => void) => {
    const { identity, rig, cutout } = friend;
    const ctx = preview.getContext("2d")!;
    preview.width = cutout.canvas.width;
    preview.height = cutout.canvas.height;
    function drawPreview() {
      ctx.clearRect(0, 0, preview.width, preview.height);
      ctx.drawImage(cutout.canvas, 0, 0);
      if (!eyes.checked) return;
      const radius = Math.min(preview.width, preview.height) * 0.102;
      for (const side of [-1, 1]) {
        const x = preview.width * 0.5 + side * radius * 1.08;
        const y = preview.height * 0.42;
        const circle = (color: string, dx: number, dy: number, r: number) => {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(x + dx * radius, y + dy * radius, radius * r, 0, 2 * Math.PI);
          ctx.fill();
        };
        circle("#23213c", 0, 0, 1.1);
        circle("white", 0, 0, 1);
        circle("#23213c", -side * 0.14, 0.08, 0.57);
        circle("white", -side * 0.14 - 0.15, -0.14, 0.16);
      }
    }
    name.value = identity.name;
    eyes.checked = !identity.hasEyes;
    eyes.onchange = drawPreview;
    drawPreview();
    options.get("walker")!.hidden = !rig.legs.length;
    select(identity.behavior);
    dialog.onclose = () => {
      dialog.onclose = null;
      eyes.onchange = null;
      if (dialog.returnValue !== "send") return;
      identity.name = name.value.trim() || identity.name;
      identity.behavior = motion;
      identity.greeting = motions[motion].greeting;
      identity.hasEyes = !eyes.checked;
      if (eyes.checked) {
        rig.eyes = [];
        rig.mouth = null;
      }
      send(friend);
    };
    dialog.returnValue = "";
    dialog.showModal();
  };
}
