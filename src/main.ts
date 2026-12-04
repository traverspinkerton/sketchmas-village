import * as THREE from "three";
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { pickTheme } from "./theme.ts";
import { buildWorld, groundHeight, POND, WORLD_RADIUS } from "./world.ts";
import { Controls, makePenguin, Player, waddle, angleLerp } from "./player.ts";
import { Creatures } from "./creatures.ts";
import { Capture } from "./capture.ts";
import { deleteCreation, listCreations, Live, uploadCreation } from "./net.ts";
import { pop, sparkle, startMusic, stopMusic } from "./audio.ts";
import { imageUrl, WORLD_ID_RE, type Creation, type PlayerState } from "./shared.ts";
import type { Cutout } from "./cutout.ts";
import type { Details } from "./capture.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------------------
// Which world are we in? /w/<code>, else the last one you visited, else a new one.

const ADJ = ["jolly", "merry", "frosty", "twinkly", "cozy", "snowy", "sparkly", "sugar", "happy", "fuzzy", "glowy", "puffy"];
const NOUN = ["elf", "mitten", "cocoa", "gumdrop", "sleigh", "snowball", "cookie", "reindeer", "star", "penguin", "candle", "pinecone"];
const newWorldCode = () =>
  `${ADJ[Math.floor(Math.random() * ADJ.length)]}-${NOUN[Math.floor(Math.random() * NOUN.length)]}-${Math.floor(10 + Math.random() * 90)}`;

function resolveWorld(): string {
  const fromPath = location.pathname.match(/^\/w\/([a-z0-9-]+)/)?.[1];
  let code = fromPath && WORLD_ID_RE.test(fromPath) ? fromPath : null;
  if (!code) {
    try {
      const saved = localStorage.getItem("world");
      if (saved && WORLD_ID_RE.test(saved)) code = saved;
    } catch {}
  }
  code ??= newWorldCode();
  try {
    localStorage.setItem("world", code);
  } catch {}
  history.replaceState(null, "", `/w/${code}${location.search}`);
  return code;
}

const world = resolveWorld();
const theme = pickTheme();
document.title = theme.title;
$("title").textContent = theme.title;
$("welcome-title").textContent = theme.title;
$("welcome-tagline").textContent = theme.tagline;
$("world-code").textContent = world;
document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.sky.top);
document.body.style.background = theme.fog;

// ---------------------------------------------------------------------------
// Renderer, scene & adaptive quality

type QualityTier = "high" | "medium" | "low";
interface QualitySpec {
  maxDpr: number;
  shadows: boolean;
  shadowMapSize: number;
  shadowRadius: number;
  shadowInterval: number;
  particleRatio: number;
}

const canvas = $<HTMLCanvasElement>("scene");
const coarse = matchMedia("(pointer: coarse)").matches;
const hwCores = navigator.hardwareConcurrency;
const devMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
const lowEnd = coarse || (hwCores !== undefined && hwCores <= 4) || (devMem !== undefined && devMem <= 4);

const QUALITY_TIERS: Record<QualityTier, QualitySpec> = {
  high: { maxDpr: coarse ? 1.35 : 1.75, shadows: true, shadowMapSize: 1024, shadowRadius: 26, shadowInterval: 1, particleRatio: 1 },
  medium: { maxDpr: coarse ? 1.2 : 1.25, shadows: true, shadowMapSize: 512, shadowRadius: 22, shadowInterval: 2, particleRatio: 0.55 },
  low: { maxDpr: 1, shadows: false, shadowMapSize: 512, shadowRadius: 20, shadowInterval: 4, particleRatio: 0.3 },
};

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance", stencil: false });
renderer.shadowMap.enabled = true;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.3;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const labels = new CSS2DRenderer({ element: $("labels") });
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 280);

const env = buildWorld(scene, theme);

let currentTier: QualityTier = lowEnd ? "medium" : "high";
let qualityLocked = false;
const qualityState = {
  tier: currentTier as QualityTier,
  avgFrameMs: 16.67,
  dpr: 1,
  shadows: true,
  shadowMapSize: 1024,
  particleRatio: 1,
  setTier(tier: QualityTier) {
    qualityLocked = true;
    applyQuality(tier);
  },
};

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  labels.setSize(w, h);
  env.setViewportHeight(renderer.domElement.height);
  camera.aspect = w / h;
  camera.fov = w < h ? 68 : 55;
  camera.updateProjectionMatrix();
}

function applyQuality(tier: QualityTier) {
  currentTier = tier;
  const spec = QUALITY_TIERS[tier];
  const dpr = Math.min(window.devicePixelRatio || 1, spec.maxDpr);
  renderer.setPixelRatio(dpr);
  resize();
  renderer.shadowMap.enabled = spec.shadows;
  env.sun.castShadow = spec.shadows;
  if (spec.shadows) {
    if (env.sun.shadow.mapSize.x !== spec.shadowMapSize) {
      env.sun.shadow.map?.dispose();
      env.sun.shadow.map = null;
      env.sun.shadow.mapSize.set(spec.shadowMapSize, spec.shadowMapSize);
    }
    env.setShadowBounds(spec.shadowRadius);
    renderer.shadowMap.needsUpdate = true;
  }
  env.setParticleRatio(spec.particleRatio);
  qualityState.tier = tier;
  qualityState.dpr = +dpr.toFixed(2);
  qualityState.shadows = spec.shadows;
  qualityState.shadowMapSize = spec.shadows ? spec.shadowMapSize : 0;
  qualityState.particleRatio = spec.particleRatio;
}

window.addEventListener("resize", resize);
applyQuality(currentTier);

const controls = new Controls(canvas, $("joy"), $("joy-knob"));
const myScarf = "#e63946";
const player = new Player(scene, theme, myScarf);
player.occluders = env.occluders;
controls.yaw = 0;
camera.position.set(0, 4, 20);

// ---------------------------------------------------------------------------
// UI helpers

let toastTimer = 0;
function toast(html: string, ms = 3500) {
  const t = $("toast");
  t.innerHTML = html;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => t.classList.remove("show"), ms);
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");

const hint = $("hint");
hint.textContent = coarse ? "Drag the left side to walk • drag the right side to look" : "WASD / arrows to walk • drag to look • space to jump";

// ---------------------------------------------------------------------------
// Creations

const creatures = new Creatures(scene, world, env.colliders, () => {});

const creationsById = new Map<string, Creation>();
function addCreation(c: Creation, celebrate: boolean, image?: HTMLCanvasElement) {
  if (creationsById.has(c.id)) return;
  creationsById.set(c.id, c);
  void creatures.add(c, { celebrate, image, faceToward: celebrate ? player.pos : undefined });
  if (celebrate) sparkle();
  renderFriends();
}
function removeCreation(id: string) {
  creationsById.delete(id);
  creatures.remove(id);
  renderFriends();
}

listCreations(world)
  .then((list) => list.forEach((c) => addCreation(c, false)))
  .catch((err) => {
    console.error(err);
    toast("Couldn't reach the village. Is the server running?");
  });

/** A clear spot a few steps in front of you. */
function spawnSpot(): { x: number; z: number } {
  const dir = new THREE.Vector3(-Math.sin(controls.yaw), 0, -Math.cos(controls.yaw));
  for (const dist of [5, 6.5, 4, 8]) {
    for (const side of [0, 1.5, -1.5, 3, -3]) {
      const x = player.pos.x + dir.x * dist + dir.z * side;
      const z = player.pos.z + dir.z * dist - dir.x * side;
      const free =
        Math.hypot(x, z) < WORLD_RADIUS - 2 &&
        Math.hypot(x - POND.x, z - POND.z) > POND.r + 0.5 &&
        !env.colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 1);
      if (free) return { x, z };
    }
  }
  return { x: player.pos.x + dir.x * 3, z: player.pos.z + dir.z * 3 };
}

const toBlob = (c: HTMLCanvasElement, type: string, q?: number) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), type, q));

async function submitDrawing(cut: Cutout, details: Details) {
  const spot = spawnSpot();
  const [image, preview] = await Promise.all([toBlob(cut.canvas, "image/png"), toBlob(cut.preview, "image/jpeg", 0.85)]);
  const creation = await uploadCreation(world, { image, preview, hint: details.hint, artist: details.artist, holiday: theme.holiday, x: spot.x, z: spot.z, aspect: cut.aspect });
  addCreation(creation, true, cut.canvas);
  // Turn to look at the newcomer.
  const toward = Math.atan2(creation.x - player.pos.x, creation.z - player.pos.z);
  player.heading = toward;
  controls.yaw = toward + Math.PI + 0.75; // over the shoulder, so you see both of you
  controls.pitch = 0.22;
  player.showcase = { target: new THREE.Vector3(creation.x, groundHeight(creation.x, creation.z), creation.z), height: creation.size, until: performance.now() + 4500 };
  const by = creation.artist ? ` by ${esc(creation.artist)}` : "";
  toast(`Meet <b>${esc(creation.name)}</b>, ${article(creation.kind)} ${esc(creation.kind)}${by}!`, 5000);
}

const capture = new Capture(submitDrawing);
$("add").onclick = () => {
  pop();
  capture.open();
};

// ---------------------------------------------------------------------------
// Visitors (other people in the same world)

interface Visitor {
  penguin: ReturnType<typeof makePenguin>;
  target: PlayerState;
  pos: THREE.Vector3;
  heading: number;
}
const visitors = new Map<string, Visitor>();
function upsertVisitor(p: PlayerState) {
  let v = visitors.get(p.id);
  if (!v) {
    const penguin = makePenguin(theme, p.color);
    scene.add(penguin.root);
    v = { penguin, target: p, pos: new THREE.Vector3(p.x, groundHeight(p.x, p.z), p.z), heading: p.ry };
    visitors.set(p.id, v);
  }
  v.target = p;
}

const live = new Live(world, (m) => {
  switch (m.t) {
    case "hello":
      m.players.forEach(upsertVisitor);
      break;
    case "creation":
      addCreation(m.creation, true);
      if (!capture.isOpen) {
        const from = m.creation.artist ? `, drawn by <b>${esc(m.creation.artist)}</b>` : "";
        toast(`<b>${esc(m.creation.name)}</b> just arrived${from}!`);
      }
      break;
    case "removed":
      removeCreation(m.id);
      break;
    case "player":
      upsertVisitor(m.p);
      break;
    case "left": {
      const v = visitors.get(m.id);
      if (v) scene.remove(v.penguin.root);
      visitors.delete(m.id);
      break;
    }
  }
});

let lastSent = { x: 0, z: 0, ry: 0, moving: false, at: 0 };
function sendPosition(now: number) {
  if (now - lastSent.at < 100) return;
  const moving = player.speed > 0.3;
  const changed =
    Math.abs(player.pos.x - lastSent.x) > 0.05 || Math.abs(player.pos.z - lastSent.z) > 0.05 || Math.abs(player.heading - lastSent.ry) > 0.05 || moving !== lastSent.moving;
  if (!changed) return;
  lastSent = { x: player.pos.x, z: player.pos.z, ry: player.heading, moving, at: now };
  live.send({ t: "move", x: +player.pos.x.toFixed(2), z: +player.pos.z.toFixed(2), ry: +player.heading.toFixed(2), moving });
}

// ---------------------------------------------------------------------------
// Tap a drawing to make it jump

const raycaster = new THREE.Raycaster();
canvas.addEventListener("pointerup", (e) => {
  if (controls.dragged) return;
  const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(creatures.meshes(), false)[0];
  const id = hit?.object.userData.creationId as string | undefined;
  if (!id) return;
  creatures.react(id);
  sparkle();
  const c = creationsById.get(id);
  if (c) toast(`<b>${esc(c.name)}</b>: “${esc(c.greeting)}”`);
});
$("jump").addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  controls.jumpRequested = true;
});

// ---------------------------------------------------------------------------
// Panels

function togglePanel(id: string, force?: boolean) {
  for (const p of ["friends", "invite"]) if (p !== id) $(p).classList.remove("open");
  $(id).classList.toggle("open", force);
}
document.querySelectorAll<HTMLElement>("[data-close]").forEach((b) => (b.onclick = () => togglePanel(b.dataset.close!, false)));
$("btn-friends").onclick = () => togglePanel("friends");
$("btn-invite").onclick = async () => {
  togglePanel("invite");
  const { default: QRCode } = await import("qrcode");
  await QRCode.toCanvas($<HTMLCanvasElement>("qr"), location.origin + `/w/${world}`, { width: 400, margin: 1, color: { dark: "#2a2c48", light: "#ffffff" } });
};
async function copyLink() {
  const url = location.origin + `/w/${world}`;
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied! Share it so others can visit.");
  } catch {
    prompt("Copy this link:", url);
  }
}
$("copy-link").onclick = copyLink;
$("world-chip").onclick = copyLink;
$("new-world").onclick = () => {
  if (!confirm("Start a fresh, empty world? (You can come back to this one with its link.)")) return;
  const code = newWorldCode();
  try {
    localStorage.setItem("world", code);
  } catch {}
  location.href = `/w/${code}${location.search}`;
};

function renderFriends() {
  const list = $("friends-list");
  const items = [...creationsById.values()].sort((a, b) => b.createdAt - a.createdAt);
  $("count").textContent = String(items.length);
  $("friends-empty").hidden = items.length > 0;
  list.replaceChildren(
    ...items.map((c) => {
      const li = document.createElement("li");
      li.innerHTML = `<img alt="" src="${imageUrl(world, c.id)}"><div class="who"><b>${esc(c.name)}</b><small>${esc(c.kind)}${c.artist ? ` · by ${esc(c.artist)}` : ""}</small></div>`;
      const visit = document.createElement("button");
      visit.className = "visit";
      visit.textContent = "Visit";
      visit.onclick = () => {
        const cr = creatures.get(c.id);
        const at = cr ? cr.root.position : new THREE.Vector3(c.x, 0, c.z);
        const len = Math.hypot(at.x, at.z);
        const dx = len > 0.1 ? at.x / len : 0, dz = len > 0.1 ? at.z / len : -1;
        const px = at.x - dx * 3.5, pz = at.z - dz * 3.5;
        player.pos.set(px, groundHeight(px, pz), pz);
        controls.yaw = Math.atan2(player.pos.x - at.x, player.pos.z - at.z);
        togglePanel("friends", false);
        creatures.react(c.id);
      };
      const del = document.createElement("button");
      del.textContent = "Remove";
      del.onclick = async () => {
        if (!confirm(`Say goodbye to ${c.name}?`)) return;
        try {
          await deleteCreation(world, c.id);
          removeCreation(c.id);
        } catch {
          toast("Couldn't remove that one. Try again?");
        }
      };
      li.append(visit, del);
      return li;
    }),
  );
}
renderFriends();

// ---------------------------------------------------------------------------
// Welcome & music

let musicOn = false;
try {
  musicOn = localStorage.getItem("music") === "on";
} catch {}
function setMusic(on: boolean) {
  musicOn = on;
  $("btn-music").setAttribute("aria-pressed", String(on));
  try {
    localStorage.setItem("music", on ? "on" : "off");
  } catch {}
  if (on) startMusic(theme.music);
  else stopMusic();
}
$("btn-music").onclick = () => setMusic(!musicOn);
$("btn-music").setAttribute("aria-pressed", String(musicOn));
$("start").onclick = () => {
  $("welcome").classList.add("gone");
  pop();
  if (musicOn) setMusic(true);
  canvas.focus();
};

// ---------------------------------------------------------------------------
// Main loop

const welcomeEl = $("welcome");
const timer = new THREE.Timer();
timer.connect(document);
let hintGone = false;
let labelsHadAny = false;
let shadowFrameCounter = 0;
let rafId = 0;

// Adaptive quality sampling state
const TIER_ORDER: readonly QualityTier[] = ["low", "medium", "high"];
let lastFrameNow = 0;
let warmupUntil = performance.now() + 800;
let sampleMs = 0;
let sampleFrames = 0;
let goodWindows = 0;
let upgradeCooldownUntil = 0;

function sampleFrameTime(now: number) {
  if (lastFrameNow > 0) {
    const rawMs = now - lastFrameNow;
    if (rawMs > 0 && rawMs < 250 && now >= warmupUntil) {
      sampleMs += rawMs;
      sampleFrames++;
      if (sampleMs >= 900 && sampleFrames >= 10) {
        const avg = sampleMs / sampleFrames;
        qualityState.avgFrameMs = +avg.toFixed(2);
        sampleMs = 0;
        sampleFrames = 0;
        if (!qualityLocked) {
          const idx = TIER_ORDER.indexOf(currentTier);
          if (avg > 36 && idx > 0) {
            applyQuality(TIER_ORDER[idx - 1]!);
            warmupUntil = now + 800;
            upgradeCooldownUntil = now + 10000;
            goodWindows = 0;
          } else if (avg < 19 && idx < TIER_ORDER.length - 1 && now >= upgradeCooldownUntil) {
            goodWindows++;
            if (goodWindows >= 5) {
              applyQuality(TIER_ORDER[idx + 1]!);
              warmupUntil = now + 1000;
              goodWindows = 0;
            }
          } else {
            goodWindows = 0;
          }
        }
      }
    }
  }
  lastFrameNow = now;
}

function frame(now = performance.now()) {
  rafId = 0;
  if (document.hidden) return;
  rafId = requestAnimationFrame(frame);
  sampleFrameTime(now);

  timer.update();
  const dt = Math.min(0.05, timer.getDelta());
  const t = timer.getElapsed();
  const blocked = capture.isOpen || !welcomeEl.classList.contains("gone");
  if (!blocked) {
    player.update(dt, t, controls, env.colliders, camera, true);
    if (!hintGone && player.speed > 1) {
      hintGone = true;
      setTimeout(() => hint.classList.add("gone"), 2500);
    }
  } else {
    // Gentle orbit behind the welcome card.
    controls.yaw += dt * 0.08;
    player.update(dt, t, controls, env.colliders, camera, false);
  }
  for (const v of visitors.values()) {
    const k = 1 - Math.exp(-dt * 8);
    const tx = v.target.x, tz = v.target.z;
    v.pos.x += (tx - v.pos.x) * k;
    v.pos.z += (tz - v.pos.z) * k;
    v.pos.y = groundHeight(v.pos.x, v.pos.z);
    v.heading = angleLerp(v.heading, v.target.ry, k);
    v.penguin.root.position.copy(v.pos);
    v.penguin.root.rotation.y = v.heading;
    waddle(v.penguin, t, v.target.moving ? 1 : 0, false);
  }
  creatures.update(dt, t, player.pos, camera);
  env.update(t, dt, player.pos);
  sendPosition(now);

  const spec = QUALITY_TIERS[currentTier];
  if (spec.shadows) {
    shadowFrameCounter++;
    if (shadowFrameCounter >= spec.shadowInterval) {
      renderer.shadowMap.needsUpdate = true;
      shadowFrameCounter = 0;
    }
  }

  renderer.render(scene, camera);
  if (creatures.list.size > 0 || labelsHadAny) {
    labels.render(scene, camera);
    labelsHadAny = creatures.list.size > 0;
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  } else {
    timer.reset();
    lastFrameNow = 0;
    sampleMs = 0;
    sampleFrames = 0;
    if (!rafId) rafId = requestAnimationFrame(frame);
  }
});

if (!document.hidden) rafId = requestAnimationFrame(frame);

// Debug/automation hook.
(window as unknown as { sketchmas: object }).sketchmas = {
  world,
  theme,
  creatures,
  player,
  controls,
  capture,
  camera,
  renderer,
  scene,
  quality: qualityState,
};
