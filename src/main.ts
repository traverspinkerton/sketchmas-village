import { enhanceMobileCamera, setupMobileViewport, setupWebGLContextRecovery } from "./mobile.ts"; // [mobile]
import * as THREE from "three";
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { resolveTheme } from "./theme.ts";
import { buildWorld, groundHeight, POND, RING_RADIUS, WORLD_RADIUS } from "./world.ts";
import { setupPostcard } from "./postcard.ts";
import { createStyleController, GRAPHICS_STYLES, type GraphicsStyle } from "./graphics.ts";
import { createFilamentGraphics } from "./filament/bridge.ts";
import { loadFilament } from "./filament/loader.ts";
import { Controls, makeCharacter, Player, waddle, angleLerp, raycastGround, type CharacterModel } from "./player.ts";
import {
  CHARACTERS,
  getCharacterMeta,
  loadSavedCharacter,
  loadSavedScarf,
  saveCharacter,
  saveScarf,
  SCARF_SWATCHES,
} from "./characters.ts";
import { Creatures, loadImage } from "./creatures.ts";
import type { Capture } from "./capture.ts";
import type { Newcomer } from "./magic.ts";
import { allocateSpawnSpots } from "./spawn.ts";
import {
  ApiError,
  AuthError,
  clearWorldToken,
  deleteCreation,
  getWorldInfo,
  getWorldToken,
  listCreations,
  Live,
  uploadCreation,
} from "./net.ts";
import { setupArchive } from "./archive.ts";
import { createTrail } from "./trail.ts";
import { babble, boing, footfall, effectsOn, setEffects, setStride, pop, sparkle, startMusic, stopMusic, tap } from "./audio.ts";
import {
  DEFAULT_CHARACTER_ID,
  DEFAULT_THEME_SETTINGS,
  imageUrl,
  MAX_IMAGE_BYTES,
  sanitizeCharacterId,
  WORLD_ID_RE,
  type CharacterId,
  type Creation,
  type PlayerState,
  type WorldInfo,
} from "./shared.ts";
import {
  consumeJustEntered,
  initHomeScreen,
  markJustEntered,
  setupSettingsPanel,
  setupUnlockModal,
  wirePasswordToggles,
} from "./village-ui.ts";
import { Sharing } from "./share.ts"; // [share]
import { prettyVillageName } from "./shareTypes.ts"; // [share]
// [kids]
import "./kids.css";
import "./magic.css";
import "./mobile.css"; // [mobile] after kids.css so the responsive fixes win
import "./polish.css";
import "./game.css";
import { installEmojiSpacing } from "./emoji-spacing.ts";
import { Celebration, FriendFinder, friendlyError, GrownUpGate, PenguinDance } from "./kids.ts";
// [/kids]

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------------------
// Renderer, scene & adaptive quality

type QualityTier = "high" | "medium" | "low";
interface QualitySpec {
  maxDpr: number;
  shadows: boolean;
  shadowMapSize: number;
  shadowRadius: number;
  particleRatio: number;
}
const TIER_ORDER: readonly QualityTier[] = ["low", "medium", "high"];

function createSceneBase(theme: ReturnType<typeof resolveTheme>) {
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.sky.top);
  document.body.style.background = theme.fog;

  const canvas = $<HTMLCanvasElement>("scene");
  const coarse = matchMedia("(pointer: coarse)").matches;
  const hwCores = navigator.hardwareConcurrency;
  const devMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const lowEnd = coarse || (hwCores !== undefined && hwCores <= 4) || (devMem !== undefined && devMem <= 4);

  const QUALITY_TIERS: Record<QualityTier, QualitySpec> = {
    high: { maxDpr: coarse ? 1.35 : 1.75, shadows: true, shadowMapSize: coarse ? 1024 : 2048, shadowRadius: 28, particleRatio: 1 },
    medium: { maxDpr: coarse ? 1.2 : 1.25, shadows: true, shadowMapSize: 1024, shadowRadius: 22, particleRatio: 0.55 },
    low: { maxDpr: 1, shadows: false, shadowMapSize: 512, shadowRadius: 20, particleRatio: 0.3 },
  };

  // three.js is the scene graph; Google Filament (WebAssembly) draws it into `canvas`.
  // See src/filament/bridge.ts and docs/renderer-migration.md.
  const labels = new CSS2DRenderer({ element: $("labels") });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 280);

  const env = buildWorld(scene, theme);
  env.sun.shadow.radius = 2.4;

  let currentTier: QualityTier = lowEnd ? "medium" : "high";
  const graphics = createFilamentGraphics({
    canvas,
    scene,
    camera,
    theme,
    sun: env.sun,
    style: createStyleController(theme, currentTier),
  });
  let pixelRatio = 1;
  let qualityLocked = false;
  const qualityListeners = new Set<(tier: QualityTier) => void>(); // [mobile]
  const quality = {
    tier: currentTier as QualityTier,
    avgFrameMs: 16.67,
    dpr: 1,
    shadows: true,
    shadowMapSize: coarse ? 1024 : 2048,
    particleRatio: 1,
    setTier(tier: QualityTier) {
      qualityLocked = true;
      applyQuality(tier);
    },
    onChange(fn: (tier: QualityTier) => void) {
      qualityListeners.add(fn);
      return () => qualityListeners.delete(fn);
    },
  };

  let lastResizeW = -1;
  let lastResizeH = -1;
  let lastResizeDpr = -1;
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    if (w === lastResizeW && h === lastResizeH && pixelRatio === lastResizeDpr) return;
    lastResizeW = w;
    lastResizeH = h;
    lastResizeDpr = pixelRatio;
    canvas.width = Math.max(1, Math.floor(w * pixelRatio));
    canvas.height = Math.max(1, Math.floor(h * pixelRatio));
    graphics.resize(w, h, pixelRatio);
    labels.setSize(w, h);
    env.setViewportHeight(canvas.height);
    camera.aspect = w / h;
    camera.fov = w < h ? 68 : 55;
    camera.updateProjectionMatrix();
  }

  function applyQuality(tier: QualityTier) {
    currentTier = tier;
    const spec = QUALITY_TIERS[tier];
    const dpr = Math.min(window.devicePixelRatio || 1, spec.maxDpr);
    pixelRatio = dpr;
    graphics.setTier(tier);
    resize();
    env.sun.castShadow = spec.shadows;
    if (spec.shadows) env.setShadowBounds(spec.shadowRadius);
    env.setParticleRatio(spec.particleRatio);
    quality.tier = tier;
    quality.dpr = +dpr.toFixed(2);
    quality.shadows = spec.shadows;
    quality.shadowMapSize = spec.shadows ? spec.shadowMapSize : 0;
    quality.particleRatio = spec.particleRatio;
    for (const fn of qualityListeners) fn(tier); // [mobile]
  }

  window.addEventListener("resize", resize);
  setupMobileViewport(resize); // [mobile]
  applyQuality(currentTier);

  // Adaptive quality: step down when frames stay slow, back up when they stay fast.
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
          quality.avgFrameMs = +avg.toFixed(2);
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

  /** Runs `step` every animation frame, pausing while the tab is hidden or WebGL context is lost, then renders. */
  function runLoop(step: (dt: number, t: number, now: number) => void, shouldRenderLabels: () => boolean = () => true) {
    const timer = new THREE.Timer();
    timer.connect(document);
    let rafId = 0;
    let labelsHadAny = false;
    let contextLost = false; // [mobile]
    function frame(now = performance.now()) {
      rafId = 0;
      if (document.hidden || contextLost) return;
      rafId = requestAnimationFrame(frame);
      sampleFrameTime(now);
      timer.update();
      const dt = Math.min(0.05, timer.getDelta());
      const t = timer.getElapsed();
      step(dt, t, now);
      graphics.update(t);
      graphics.render();
      const wantLabels = shouldRenderLabels();
      if (wantLabels || labelsHadAny) labels.render(scene, camera);
      labelsHadAny = wantLabels;
    }
    const pauseLoop = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    };
    const resumeLoop = () => {
      if (document.hidden || contextLost) return;
      timer.reset();
      lastFrameNow = 0;
      sampleMs = 0;
      sampleFrames = 0;
      if (!rafId) rafId = requestAnimationFrame(frame);
    };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) pauseLoop();
      else resumeLoop();
    });
    // [mobile] WebGL context loss/restore handling
    setupWebGLContextRecovery(canvas, {
      onLost: () => {
        contextLost = true;
        pauseLoop();
        controls.reset();
      },
      // Filament can't rebuild its GPU state on a restored context; start fresh instead.
      onRestored: () => location.reload(),
    });
    // [/mobile]
    if (!document.hidden) rafId = requestAnimationFrame(frame);
  }

  const controls = new Controls(canvas, $("joy"), $("joy-knob"));
  const myScarf = loadSavedScarf(theme.accents[0] ?? "#e63946");
  const myCharacter = loadSavedCharacter();
  const player = new Player(scene, theme, myScarf, myCharacter);
  player.occluders = env.occluders;
  // Frame the village square with the central landmark to the right.
  controls.yaw = 0.43;
  controls.pitch = 0.2;
  controls.distance = 7;
  camera.position.set(0, 4, 20);

  return { canvas, coarse, graphics, labels, scene, camera, env, controls, player, quality, runLoop };
}

/** Only the native asset exporter needs the 3D scene on the home route. */
function bootHome() {
  const theme = resolveTheme(DEFAULT_THEME_SETTINGS);
  document.title = "Sketch Village";
  initHomeScreen(theme.music);
  $("welcome").dataset.ready = "";
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("exportAssets")) {
    const { graphics, scene, player, env, runLoop } = createSceneBase(theme);
    runLoop((dt, t) => env.update(t, dt, player.pos), () => false);
    void import("./filament/export-assets.ts").then(({ runAssetExport }) =>
      runAssetExport({ bridge: () => graphics.bridge, scene, theme, playerRoot: player.penguin.root, colliders: env.colliders }),
    );
  }
}

/** Active village route (/w/<code>). */
async function bootVillage(world: string) {
  // Start downloading Filament JS/WASM + .filamat materials immediately in parallel with getWorldInfo().
  void loadFilament().catch(() => {});
  wirePasswordToggles();
  try {
    localStorage.setItem("world", world);
  } catch {}
  // [share] Arriving from /s/<world>/<id>: the landing overlay greets the visitor, so keep the welcome card out of its way.
  if (Sharing.landingFor(world)) $("welcome").classList.add("gone");
  history.replaceState(null, "", `/w/${world}${location.search}`);

  let worldInfo: WorldInfo;
  try {
    worldInfo = await getWorldInfo(world);
  } catch {
    worldInfo = {
      id: world,
      name: world,
      theme: { ...DEFAULT_THEME_SETTINGS },
      locked: false,
      exists: false,
    };
  }

  const theme = resolveTheme(worldInfo.theme);
  const { canvas, coarse, graphics, labels, scene, camera, env, controls, player, quality, runLoop } = createSceneBase(theme);
  void labels;

  const isOwner = () => getWorldToken(world)?.startsWith("owner-") === true;
  function applyWorldInfo(info: WorldInfo) {
    $("btn-archive").hidden = !isOwner();
    $("btn-invite").hidden = !isOwner();
    $("btn-settings").hidden = !isOwner();
    $("guest-note").hidden = isOwner();
    worldInfo = info;
    document.title = info.name === "Sketch Village" ? "Sketch Village" : `${info.name} — Sketch Village`;
    $("title").textContent = info.name;
    $("welcome-title").textContent = info.name;
    $("welcome-tagline").textContent = theme.tagline;
    $("world-code").textContent = world;
    $("lock-badge").hidden = !info.locked;
    $("invite-lock-note").hidden = !info.locked;
  }
  applyWorldInfo(worldInfo);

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
  hint.innerHTML = coarse
    ? "Tap to walk · Drag right side to look"
    : "<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk <i>·</i> <kbd>Space</kbd> jump <i>·</i> Drag to look";

  const shortHint = document.createElement("span");
  shortHint.className = "compact-hint";
  shortHint.textContent = coarse ? "Tap to walk" : "Click to walk";
  const fullHint = document.createElement("span");
  fullHint.className = "full-hint";
  fullHint.append(...hint.childNodes);
  hint.append(shortHint, fullHint);

  // [kids] Kid-friendly controllers (grown-up gate, celebrations, dance, friend compass)
  const gate = new GrownUpGate();
  const celebration = new Celebration();
  const dance = new PenguinDance();
  const friendFinder = new FriendFinder((id) => visitCreation(id));
  function syncFriendFinder(preferId?: string) {
    const token = getWorldToken(world);
    let chosen =
      (preferId ? creationsById.get(preferId) : undefined) ??
      (friendFinder.targetId ? creationsById.get(friendFinder.targetId) : undefined);
    if (!chosen) {
      let newestAt = -Infinity;
      for (const c of creationsById.values()) {
        if (c.createdAt > newestAt) {
          newestAt = c.createdAt;
          chosen = c;
        }
      }
    }
    friendFinder.setTarget(chosen ? { id: chosen.id, name: chosen.name, imgSrc: imageUrl(world, chosen.id, token) } : null);
  }
  // [/kids]

  // ---------------------------------------------------------------------------
  // Creations

  const creatures = new Creatures(
    scene,
    world,
    env.colliders,
    (c) => {
      // [kids] Friendly chime when the penguin walks up to a friend; living drawings chatter back
      if (c.rig && (c.behavior !== "still" || c.rig.mouth)) babble(c.size, ((c.createdAt / 7919) % 1) + 0.13);
      else pop();
    },
    quality.tier,
  );
  quality.onChange((tier) => creatures.setQualityTier(tier)); // [mobile]

  const creationsById = new Map<string, Creation>();
  let friendsDirty = true;
  function addCreation(c: Creation, celebrate: boolean, own?: { image: HTMLCanvasElement; paper: HTMLCanvasElement }, deferUi = false) {
    if (creationsById.has(c.id)) return;
    creationsById.set(c.id, c);
    void creatures.add(c, { celebrate, image: own?.image, paper: own?.paper, faceToward: celebrate ? player.pos : undefined });
    if (celebrate) {
      // Your own drawing climbs out of its paper first (see Creatures.startArrival).
      window.setTimeout(() => {
        sparkle();
        celebration.trigger(c.name, { artist: c.artist }); // [kids]
      }, own ? 1450 : 0);
    }
    if (!deferUi) {
      syncFriendFinder(celebrate ? c.id : undefined); // [kids]
      markFriendsDirty();
    }
  }
  function removeCreation(id: string) {
    if (!creationsById.delete(id)) return;
    creatures.remove(id);
    syncFriendFinder(); // [kids]
    markFriendsDirty();
  }

  // ---------------------------------------------------------------------------
  // New drawings

  /** Uploads in flight, so the village's own "new drawing" message doesn't beat the big entrance. */
  let saving: Promise<unknown> = Promise.resolve();
  /** Newcomers take turns: everyone gets their moment. */
  let entrance: Promise<unknown> = Promise.resolve();
  const ENTRANCE_MS = 3600;

  /** Saves a finished drawing, then lets it step out of its paper in front of you. */
  async function welcome(n: Newcomer): Promise<void> {
    const { encodeCutoutBlobs } = await import("./cutout.ts");
    const { image, preview } = await encodeCutoutBlobs(n.cutout, MAX_IMAGE_BYTES);
    const turn = entrance;
    let done: () => void = () => {};
    entrance = new Promise<void>((r) => (done = r));
    await turn;
    try {
      // Friends from the same page pop up next to the star, without stealing the show.
      const beside = n.friend && player.showcase ? player.showcase.target : null;
      const spot = allocateSpawnSpots(
        { playerX: beside?.x ?? player.pos.x, playerZ: beside?.z ?? player.pos.z, yaw: beside ? controls.yaw - Math.PI / 2 : controls.yaw, reach: beside ? 0.45 : 1, worldRadius: WORLD_RADIUS, pond: POND, colliders: [...env.colliders, ...creatures.footprints()] },
        1,
      )[0]!;
      const upload = uploadCreation(world, {
        image, preview, hint: "", artist: n.artist, holiday: theme.holiday, x: spot.x, z: spot.z,
        aspect: n.cutout.aspect, identity: n.identity, rig: n.rig,
      });
      saving = Promise.allSettled([saving, upload]);
      const { creation, archivedId } = await upload;
      if (archivedId) {
        removeCreation(archivedId);
        archive.invalidate();
        toast(isOwner() ? "A friend moved to Saved drawings. Find it under Friends." : "A friend moved to Saved drawings.");
      }
      captureInstance?.reveal();
      addCreation(creation, true, { image: n.cutout.canvas, paper: n.paper });
      if (beside && player.showcase) {
        player.showcase.until = performance.now() + 5000;
      } else {
        // Turn to look at the newcomer.
        const toward = Math.atan2(creation.x - player.pos.x, creation.z - player.pos.z);
        player.heading = toward;
        controls.yaw = toward + Math.PI + 0.55; // over the shoulder, so you see both of you
        controls.pitch = 0.16;
        player.showcase = {
          target: new THREE.Vector3(creation.x, groundHeight(creation.x, creation.z), creation.z),
          height: creation.size,
          until: performance.now() + 7000,
        };
      }
      window.setTimeout(done, beside ? 1800 : ENTRANCE_MS);
    } catch (err) {
      done();
      throw err;
    }
  }

  // The camera, cutout and magic code is only downloaded when someone taps Draw!
  let capturePromise: Promise<Capture> | null = null;
  let captureInstance: Capture | null = null;
  function ensureCapture(): Promise<Capture> {
    capturePromise ??= Promise.all([import("./capture.ts"), import("./magic.ts")]).then(([{ Capture }, { MagicQueue }]) => {
      const queue = new MagicQueue(world, () => theme.holiday, () => captureInstance?.refresh(), welcome);
      captureInstance = new Capture(queue, (html, ms) => toast(html, ms), gate);
      enhanceMobileCamera(captureInstance); // [mobile]
      return captureInstance;
    });
    return capturePromise;
  }

  // Ready in the background, so dropping a photo onto the page works right away.
  window.setTimeout(() => void ensureCapture(), 5000);

  const isCaptureOpen = () => Boolean(captureInstance?.isOpen);

  $("add").onclick = () => {
    pop();
    closePanels();
    void ensureCapture().then((capture) => capture.open());
  };

  // ---------------------------------------------------------------------------
  // Visitors & live updates

  interface Visitor {
    penguin: CharacterModel;
    character: CharacterId;
    color: string;
    target: PlayerState;
    dance: PenguinDance;
    jumpTime: number;
    pos: THREE.Vector3;
    heading: number;
  }
  const visitors = new Map<string, Visitor>();
  function upsertVisitor(p: PlayerState) {
    const nextChar = sanitizeCharacterId(p.character ?? DEFAULT_CHARACTER_ID);
    const nextColor = p.color;
    let v = visitors.get(p.id);
    if (!v) {
      const penguin = makeCharacter(nextChar, theme, nextColor);
      scene.add(penguin.root);
      v = {
        penguin,
        character: nextChar,
        color: nextColor,
        target: p,
        dance: new PenguinDance(),
        jumpTime: 0,
        pos: new THREE.Vector3(p.x, groundHeight(p.x, p.z), p.z),
        heading: p.ry,
      };
      visitors.set(p.id, v);
    } else if (v.character !== nextChar || v.color !== nextColor) {
      scene.remove(v.penguin.root);
      const penguin = makeCharacter(nextChar, theme, nextColor);
      penguin.root.position.copy(v.pos);
      penguin.root.rotation.y = v.heading;
      scene.add(penguin.root);
      v.penguin = penguin;
      v.character = nextChar;
      v.color = nextColor;
    }
    v.target = p;
  }

  let live: Live | null = null;
  let ignoreAuthChangeUntil = 0;
  const trail = createTrail({
    world, scene, props: env.colliders, controls, player, visitors, snow: theme.snowCaps, closePanels,
    online: () => live?.connected ?? false,
    celebrate: stop => {
      creatures.celebrateStar(stop.x, stop.z);
      live?.send({ t: "gesture", gesture: { action: "star" } });
      player.greet();
    },
    rally: () => {
      live?.send({ t: "gesture", gesture: { action: "rally" } });
      dance.trigger();
      toast("Your friends can walk over now!");
    },
  });

  const menu = $<HTMLDialogElement>("game-menu");
  const postcard = setupPostcard({
    controls, player, graphics, closePanels, toast,
    guard: (reason, proceed, cancel) => gate.require(reason, proceed, cancel),
    pose: () => { player.greet(); dance.trigger(); },
  });
  $("btn-menu").onclick = () => {
    closePanels();
    tap();
    controls.reset();
    menu.showModal();
  };
  menu.querySelector<HTMLButtonElement>(".book-close")!.onclick = () => menu.close();
  menu.querySelectorAll(".adult-actions button, #leave-world").forEach(btn => {
    btn.addEventListener("click", () => menu.close(), { capture: true });
  });
  $("leave-world").onclick = () => $("enter-home").click();
  const effects = $("btn-effects");
  effects.setAttribute("aria-pressed", String(effectsOn));
  effects.onclick = () => {
    setEffects(!effectsOn);
    effects.setAttribute("aria-pressed", String(effectsOn));
    tap();
  };
  const stylePicker = $<HTMLSelectElement>("art-style");
  for (const style of GRAPHICS_STYLES) stylePicker.add(new Option(style.label, style.id));
  stylePicker.value = graphics.style;
  stylePicker.onchange = () => {
    graphics.setStyle(stylePicker.value as GraphicsStyle, true);
    tap();
  };

  function clearVisitors() {
    for (const v of visitors.values()) scene.remove(v.penguin.root);
    visitors.clear();
  }


  function promptUnlock(message?: string) {
    clearWorldToken(world);
    live?.close();
    live = null;
    clearVisitors();
    postcard.exit();
    gate.close();
    document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach(d => d.close());
    captureInstance?.close();
    // [share] Don't stack the password prompt under the share landing; "Visit this village" asks instead.
    if (sharing.landingOpen) return;
    togglePanel("character-panel", false);
    togglePanel("settings", false);
    togglePanel("friends", false);
    togglePanel("invite", false);
    unlockModal.show(worldInfo.name, message);
  }

  function startLive() {
    live?.close();
    let reconnect = false;
    live = new Live(
      world,
      (m) => {
        switch (m.t) {
          case "hello":
            clearVisitors();
            if (reconnect) {
              void loadCreations(true);
              archive.invalidate();
            }
            reconnect = true;
            m.players.forEach(upsertVisitor);
            sendPosition(performance.now(), true);
            break;
          case "gesture": {
            const v = visitors.get(m.id);
            if (!v) break;
            const g = m.gesture;
            if (g.action === "jump") v.jumpTime = 0.62;
            else if (g.action === "greet") creatures.react(g.drawing);
            else {
              v.dance.trigger(false);
              if (g.action === "rally") trail.invite(m.id);
              if (g.action === "star") v.jumpTime = 0.62;
              if (g.action === "wave" && v.pos.distanceTo(player.pos) < 10) {
                player.greet(v.pos);
                if (!isCaptureOpen()) toast(getCharacterMeta(v.character).label + " waved hello!", 1500);
              }
            }
            break;
          }
          case "creation":
            // A restore into an open spot has no accompanying removal event.
            archive.invalidate();
            void saving.then(() => {
              if (creationsById.has(m.creation.id)) return;
              addCreation(m.creation, true);
              if (!isCaptureOpen()) {
                const from = m.creation.artist ? `, drawn by <b>${esc(m.creation.artist)}</b>` : "";
                toast(`<b>${esc(m.creation.name)}</b> just arrived${from}!`);
              }
            });
            break;
          case "removed":
            // Keep removals in the same queue as arrivals, even during an upload.
            void saving.then(() => removeCreation(m.id));
            archive.invalidate();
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
          case "settings": {
            const prevName = worldInfo.name;
            const nextInfo: WorldInfo = {
              ...worldInfo,
              name: m.name,
              theme: m.theme,
              locked: m.locked,
              exists: true,
            };
            applyWorldInfo(nextInfo);
            settingsPanel.sync(nextInfo);
            if (m.authChanged && Date.now() > ignoreAuthChangeUntil) {
              promptUnlock("The village password was updated. Enter the new password to continue.");
            } else if (m.themeChanged && Date.now() > ignoreAuthChangeUntil) {
              toast("This village’s theme was updated! Reloading…");
              markJustEntered(world);
              setTimeout(() => location.reload(), 900);
            } else if (m.name !== prevName && Date.now() > ignoreAuthChangeUntil) {
              toast(`Village renamed to <b>${esc(m.name)}</b>!`);
            }
            break;
          }
        }
      },
      {
        onDisconnect: clearVisitors,
        onAuthError: () => {
          if (Date.now() > ignoreAuthChangeUntil) {
            promptUnlock("The village password was updated. Enter the new password to continue.");
          }
        },
      },
    );
  }

  async function loadCreations(reconcile = false): Promise<boolean> {
    const previous = reconcile ? [...creationsById.keys()] : [];
    try {
      const list = await listCreations(world);
      if (previous.length) {
        const current = new Set(list.map(c => c.id));
        for (const id of previous) if (!current.has(id)) removeCreation(id);
      }
      for (let i = 0; i < list.length; i++) addCreation(list[i]!, false, undefined, true);
      syncFriendFinder();
      markFriendsDirty();
      return true;
    } catch (err) {
      if (err instanceof AuthError) {
        promptUnlock();
        return false;
      }
      console.error(err);
      toast(friendlyError(err, "🐧 Oops! The village is taking a quick nap. Try again soon!"));
      return true;
    }
  }

  const unlockModal = setupUnlockModal(world, (info) => {
    applyWorldInfo(info);
    settingsPanel.sync(info);
    void loadCreations().then((ok) => {
      if (!ok) return;
      startLive();
      pop();
      if (musicOn) setMusic(true);
      canvas.focus();
      const then = afterUnlock;
      afterUnlock = null;
      then?.();
    });
  });
  /** Runs once a password prompt is answered (e.g. "Visit this village" from a share link). */
  let afterUnlock: (() => void) | null = null;

  let lastSent = { x: 0, z: 0, ry: 0, moving: false, character: player.character as CharacterId, color: player.scarf, at: 0 };
  function sendPosition(now: number, force = false) {
    if (!live || (!force && now - lastSent.at < 100)) return;
    const moving = player.speed > 0.3;
    const changed =
      force ||
      Math.abs(player.pos.x - lastSent.x) > 0.05 ||
      Math.abs(player.pos.z - lastSent.z) > 0.05 ||
      Math.abs(player.heading - lastSent.ry) > 0.05 ||
      moving !== lastSent.moving ||
      player.character !== lastSent.character ||
      player.scarf !== lastSent.color;
    if (!changed) return;
    lastSent.x = player.pos.x;
    lastSent.z = player.pos.z;
    lastSent.ry = player.heading;
    lastSent.moving = moving;
    lastSent.character = player.character;
    lastSent.color = player.scarf;
    lastSent.at = now;
    live.send({
      t: "move",
      x: +player.pos.x.toFixed(2),
      z: +player.pos.z.toFixed(2),
      ry: +player.heading.toFixed(2),
      moving,
      character: player.character,
      color: player.scarf,
    });
  }

  // ---------------------------------------------------------------------------
  // Tap a drawing to make it jump

  const raycaster = new THREE.Raycaster();
  canvas.addEventListener("pointerup", (e) => {
    if (postcard.active || menu.open || gate.isOpen || controls.dragged || e.button !== 0) return;
    const ndc = new THREE.Vector2((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(creatures.meshes(), false)[0];
    const id = hit?.object.userData.creationId as string | undefined;
    if (!id) {
      if (trail.pick(raycaster)) return;
      const pt = raycastGround(raycaster.ray);
      if (pt) player.setWalkTarget(pt.x, pt.z);
      return;
    }
    player.clearWalkTarget(); // [mobile]
    player.greet(creatures.get(id)?.root.position);
    creatures.react(id);
    live?.send({ t: "gesture", gesture: { action: "greet", drawing: id } });
    sparkle();
    const c = creationsById.get(id);
    if (c && creatures.inviteAlong(id)) toast(`<b>${esc(c.name)}</b> is coming for a walk!`, 2400);
    else if (c) toast(`<b>${esc(c.name)}</b>: “${esc(c.greeting)}”`);

  });
  $("jump").addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    controls.jumpRequested = true;
  });
  // [kids] Easy Wave/Dance button for the character — nearby friends jump & wave back!
  $("btn-dance").onclick = () => {
    player.greet();
    live?.send({ t: "gesture", gesture: { action: "wave" } });
    dance.trigger();
    let waved = 0;
    for (const [cid, cr] of creatures.list) {
      if (cr.root.position.distanceTo(player.pos) < 7.5) {
        creatures.react(cid);
        waved++;
      }
    }
    toast(waved > 0 ? "👋 Yay! Your friends waved back!" : getCharacterMeta(player.character).danceToast);
  };
  // [/kids]

  // ---------------------------------------------------------------------------
  // Panels & character picker

  const archive = setupArchive(world, gate, isOwner, ({ creation, archivedId }) => {
    if (archivedId) removeCreation(archivedId);
    addCreation(creation, true);
  }, () => promptUnlock(), () => void loadCreations(true));

  const PANEL_IDS = ["character-panel", "friends", "invite", "settings"] as const;
  /** The HUD button that opens each panel; it shows a pressed state while its panel is open. */
  const PANEL_TRIGGERS: Record<(typeof PANEL_IDS)[number], string> = {
    "character-panel": "btn-character",
    friends: "btn-friends",
    invite: "btn-invite",
    settings: "btn-settings",
  };
  function togglePanel(id: string, force?: boolean) {
    for (const p of PANEL_IDS) {
      const open = p === id ? $(p).classList.toggle("open", force) : ($(p).classList.remove("open"), false);
      if (p === "friends" && !open) archive.close();
      $(PANEL_TRIGGERS[p]).classList.toggle("is-open", open);
    }
  }
  function closePanels(): boolean {
    const wasOpen = PANEL_IDS.some((p) => $(p).classList.contains("open"));
    if (wasOpen) PANEL_IDS.forEach((p) => togglePanel(p, false));
    return wasOpen;
  }
  document.querySelectorAll<HTMLElement>("[data-close]").forEach((b) => (b.onclick = () => { tap(); togglePanel(b.dataset.close!, false); }));
  // Escape or a tap on the village closes whichever panel is open (sheets and the gate handle their own Escape).
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || isCaptureOpen() || gate.isOpen) return;
    if (closePanels()) tap();
  });
  canvas.addEventListener("pointerdown", () => {
    closePanels();
  });

  const charGridEl = $("character-grid");
  const scarfSwatchesEl = $("scarf-swatches");
  const welcomeCharStripEl = $("welcome-char-strip");
  const charBtnEmoji = $("char-btn-emoji");
  const charBtnLabel = $("char-btn-label");

  const charCardBtns = new Map<CharacterId, HTMLButtonElement>();
  const welcomeCharBtns = new Map<CharacterId, HTMLButtonElement>();
  const scarfBtns = new Map<string, HTMLButtonElement>();

  function syncCharacterUI() {
    const meta = getCharacterMeta(player.character);
    charBtnEmoji.textContent = meta.emoji;
    $("step-char-pic").textContent = meta.emoji;
    charBtnLabel.textContent = meta.label;
    $("btn-character").setAttribute("aria-label", `Choose your character (currently ${meta.label})`);
    for (const [id, btn] of charCardBtns) {
      const selected = id === player.character;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-checked", String(selected));
    }
    for (const [id, btn] of welcomeCharBtns) {
      const selected = id === player.character;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-checked", String(selected));
    }
    const curScarf = player.scarf.toLowerCase();
    for (const [hex, btn] of scarfBtns) {
      const selected = hex === curScarf;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-checked", String(selected));
    }
  }

  function pickCharacter(id: CharacterId, celebrate = true) {
    const changed = player.character !== id;
    player.setAppearance(id, player.scarf);
    saveCharacter(id);
    syncCharacterUI();
    // Face the camera so the user gets an immediate clear view of their character's face.
    player.heading = controls.yaw;
    sendPosition(performance.now(), true);
    if (celebrate) {
      pop();
      dance.trigger();
      if (changed && $("welcome").classList.contains("gone")) {
        const meta = getCharacterMeta(id);
        toast(`${meta.emoji} Now playing as <b>${meta.label}</b>!`, 2200);
      }
    } else {
      tap();
    }
  }

  function pickScarf(hex: string) {
    const norm = hex.toLowerCase();
    player.setAppearance(player.character, norm);
    saveScarf(norm);
    syncCharacterUI();
    player.heading = controls.yaw;
    sendPosition(performance.now(), true);
    tap();
  }

  for (const c of CHARACTERS) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "character-card";
    card.setAttribute("role", "radio");
    card.setAttribute("aria-checked", "false");
    card.dataset.character = c.id;
    card.innerHTML = `<span class="character-badge" style="background:${c.swatch}" aria-hidden="true">${c.emoji}</span><span class="character-name">${c.label}</span>`;
    card.onclick = () => pickCharacter(c.id, true);
    charCardBtns.set(c.id, card);
    charGridEl.append(card);

    const wBtn = document.createElement("button");
    wBtn.type = "button";
    wBtn.className = "welcome-char-btn";
    wBtn.setAttribute("role", "radio");
    wBtn.setAttribute("aria-checked", "false");
    wBtn.setAttribute("aria-label", c.label);
    wBtn.dataset.character = c.id;
    wBtn.innerHTML = `<span class="wc-emoji" aria-hidden="true">${c.emoji}</span><span class="wc-name">${c.label}</span>`;
    wBtn.onclick = () => pickCharacter(c.id, false);
    welcomeCharBtns.set(c.id, wBtn);
    welcomeCharStripEl.append(wBtn);
  }

  for (const sw of SCARF_SWATCHES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "scarf-swatch";
    b.style.background = sw.hex;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", "false");
    b.setAttribute("aria-label", `${sw.label} scarf`);
    b.title = sw.label;
    b.onclick = () => pickScarf(sw.hex);
    scarfBtns.set(sw.hex.toLowerCase(), b);
    scarfSwatchesEl.append(b);
  }
  syncCharacterUI();

  $("btn-character").onclick = () => {
    tap();
    const opening = !$("character-panel").classList.contains("open");
    togglePanel("character-panel");
    if (opening) {
      player.heading = controls.yaw;
    }
  };

  $("btn-friends").onclick = () => {
    tap();
    if (friendsDirty && !$("friends").classList.contains("open")) renderFriends();
    togglePanel("friends");
  };
  $("btn-invite").onclick = () => {
    tap();
    gate.require("invite from another phone", async () => {
      togglePanel("invite");
      const { default: QRCode } = await import("qrcode");
      await QRCode.toCanvas($<HTMLCanvasElement>("qr"), location.origin + `/w/${world}`, { width: 400, margin: 1, color: { dark: "#2a2c48", light: "#ffffff" } });
    });
  };

  const settingsPanel = setupSettingsPanel({
    world,
    initial: worldInfo,
    onSaved: (next, { themeChanged }) => {
      ignoreAuthChangeUntil = Date.now() + 4000;
      applyWorldInfo(next);
      togglePanel("settings", false);
      // Changing the guest password leaves the owner socket connected.
      if (themeChanged) {
        toast("Theme updated! Reloading village…");
        markJustEntered(world);
        setTimeout(() => location.reload(), 500);
      } else {
        toast("Village settings saved!");
      }
    },
    onAuthError: () => promptUnlock("Please unlock this village to change its settings."),
  });
  $("btn-settings").onclick = () => {
    tap();
    gate.require("open village settings", () => {
      settingsPanel.sync(worldInfo);
      togglePanel("settings");
    });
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
  $("world-chip").onclick = () => {
    tap();
    gate.require("copy the village link", () => void copyLink());
  };
  $("new-world").onclick = () => {
    location.href = `/${location.search}`;
  };
  $("enter-home").onclick = () => {
    tap();
    gate.require("leave this village", () => {
      location.href = `/${location.search}`;
    });
  };

  // ---------------------------------------------------------------------------
  // [share] Social sharing (src/share.ts). Must exist before the first renderFriends().

  const shareLanding = Sharing.landingFor(world);
  const sharing = new Sharing({
    world,
    villageName: () => (worldInfo.name && worldInfo.name !== world ? worldInfo.name : prettyVillageName(world)),
    isLocked: () => worldInfo.locked,
    palette: { skyTop: theme.sky.top, skyBottom: theme.sky.horizon, ground: theme.ground },
    creations: () => [...creationsById.values()],
    liveModel: (id) => creatures.getFullDetail(id)?.pivot ?? null,
    snapshot: () => graphics.capture(),
    imageSrc: (id) => imageUrl(world, id), // the key provider (net.ts) adds ?key= for locked villages
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      const token = getWorldToken(world);
      if (token) headers.set("Authorization", `Bearer ${token}`);
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401) {
        sharing.close();
        promptUnlock("Please unlock this village to share from it.");
      }
      return res;
    },
    toast,
    enterWorld: (onReady) => {
      if (worldInfo.locked && !getWorldToken(world)) {
        afterUnlock = onReady;
        promptUnlock();
        return;
      }
      document.body.classList.remove("mode-locked");
      $("welcome").classList.add("gone");
      pop();
      if (musicOn) setMusic(true);
      canvas.focus();
      onReady();
    },
    visit: (id) => visitCreation(id),
    startNewVillage: () => {
      location.href = `/${location.search}#create`;
    },
    closePanels: () => void closePanels(),
    guardShare: (reason, proceed) => gate.require(reason, proceed), // [kids]
  });
  // [/share]

  /** Walk up to a drawing (♥ list "Go see!", Find friend pill, and arriving from a share link). */
  function visitCreation(id: string) {
    const c = creationsById.get(id);
    if (!c) return;
    const cr = creatures.get(id);
    const at = cr ? cr.root.position : new THREE.Vector3(c.x, 0, c.z);
    const len = Math.hypot(at.x, at.z);
    const dx = len > 0.1 ? at.x / len : 0, dz = len > 0.1 ? at.z / len : -1;
    const px = at.x - dx * 3.5, pz = at.z - dz * 3.5;
    player.clearWalkTarget();
    player.pos.set(px, groundHeight(px, pz), pz);
    player.heading = Math.atan2(at.x - px, at.z - pz); // [kids] face the friend
    controls.yaw = Math.atan2(player.pos.x - at.x, player.pos.z - at.z);
    controls.pitch = 0.2;
    player.showcase = { target: new THREE.Vector3(at.x, groundHeight(at.x, at.z), at.z), height: c.size, until: performance.now() + 2600 }; // [kids]
    togglePanel("friends", false);
    player.greet(creatures.get(id)?.root.position);
    creatures.react(id);
    live?.send({ t: "gesture", gesture: { action: "greet", drawing: id } });
    sparkle(); // [kids]
    syncFriendFinder(id); // [kids]
    toast(`🧭 Saying hello to <b>${esc(c.name)}</b>!`);
  }

  function markFriendsDirty() {
    friendsDirty = true;
    const count = creationsById.size;
    $("count").textContent = String(count);
    $("friends-empty").hidden = count > 0;
    if ($("friends").classList.contains("open")) renderFriends();
  }

  function renderFriends() {
    friendsDirty = false;
    const list = $("friends-list");
    const items = [...creationsById.values()].sort((a, b) => b.createdAt - a.createdAt);
    $("count").textContent = String(items.length);
    $("friends-empty").hidden = items.length > 0;
    const token = getWorldToken(world);
    list.replaceChildren(
      ...items.map((c) => {
        const li = document.createElement("li");
        li.className = "friend-card";
        const mainBtn = document.createElement("button");
        mainBtn.type = "button";
        mainBtn.className = "friend-main-btn";
        mainBtn.setAttribute("aria-label", `Take me to ${c.name}`);
        mainBtn.innerHTML = `<span class="friend-thumb-wrap"><img alt="" loading="lazy" decoding="async" src="${imageUrl(world, c.id, token)}"></span><span class="who"><b>${esc(c.name)}</b><small>${esc(c.kind)}${c.artist ? ` · by ${esc(c.artist)}` : ""}</small></span><span class="friend-go-pill">🧭 Go see!</span>`;
        mainBtn.onclick = () => {
          tap();
          visitCreation(c.id);
        };

        li.append(mainBtn);
        if (!isOwner()) return li;
        const grownRow = document.createElement("div");
        grownRow.className = "friend-grownup-row";
        const grownLabel = document.createElement("span");
        grownLabel.className = "friend-grownup-label";
        grownLabel.textContent = "Grown-ups:";
        const del = document.createElement("button");
        del.type = "button";
        del.className = "remove-btn";
        del.textContent = "Remove";
        del.setAttribute("aria-label", `Grown-ups: Remove ${c.name}`);
        del.onclick = () => {
          tap();
          gate.require(`remove ${c.name} from the village`, async () => {
            try {
              await deleteCreation(world, c.id);
              removeCreation(c.id);
              toast(`Said goodbye to <b>${esc(c.name)}</b>.`);
            } catch (err) {
              if (err instanceof AuthError) promptUnlock("Please unlock this village to continue.");
              else if (err instanceof ApiError && err.status === 409) {
                toast("That drawing has moved. Check Saved drawings.");
                void loadCreations(true);
              } else toast(friendlyError(err, "🐧 Couldn't remove that one. Try again?"));
            }
          });
        };
        grownRow.append(grownLabel, del);
        li.append(grownRow);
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
  $("btn-music").onclick = () => {
    tap();
    setMusic(!musicOn);
  };
  $("btn-music").setAttribute("aria-pressed", String(musicOn));
  $("start").onclick = () => {
    $("welcome").classList.add("gone");
    pop();
    if (musicOn) setMusic(true);
    canvas.focus();
  };

  // Initial entry flow: locked vs unlocked
  const justEntered = consumeJustEntered(world);
  if (shareLanding) {
    // [share] Landing overlay first. An unlocked village loads behind it; a locked one shows nothing
    // (no drawings, no header) until "Visit this village" hands off to the password prompt.
    $("welcome").classList.add("gone");
    if (worldInfo.locked && !getWorldToken(world)) document.body.classList.add("mode-locked");
    void sharing.showLanding();
  }
  if (worldInfo.locked) {
    const existingToken = getWorldToken(world);
    if (existingToken) {
      const ok = await loadCreations();
      if (ok) {
        startLive();
        if (justEntered || shareLanding) {
          $("welcome").classList.add("gone");
        } else {
          $("welcome").dataset.mode = "enter";
          $("welcome").classList.remove("gone");
        }
      }
    } else if (!shareLanding) {
      promptUnlock();
    }
  } else {
    void loadCreations();
    startLive();
    if (justEntered || shareLanding) {
      $("welcome").classList.add("gone");
    } else {
      $("welcome").dataset.mode = "enter";
      $("welcome").classList.remove("gone");
    }
  }

  // The welcome overlay now shows the right card (enter, unlock or none): reveal it.
  $("welcome").dataset.ready = "";

  // ---------------------------------------------------------------------------
  // Main loop

  let hintGone = false;
  let wasInAir = false;
  let steps = 0;
  if (musicOn && justEntered) {
    // A new document needs its own user activation before playing sound.
    const begin = () => {
      document.removeEventListener("keydown", begin);
      document.removeEventListener("pointerdown", begin);
      if (musicOn) setMusic(true);
    };
    document.addEventListener("keydown", begin);
    document.addEventListener("pointerdown", begin);
  }
  window.addEventListener("keydown", e => {
    if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || (e.target as Element)?.closest?.("input,textarea,dialog")) return;
    if (postcard.active || !welcomeEl.classList.contains("gone") || gate.isOpen || isCaptureOpen() || sharing.isOpen || sharing.landingOpen || document.querySelector("dialog[open]")) return;
    if (e.key.toLowerCase() === "m") trail.open();
    if (e.key.toLowerCase() === "e") $("btn-dance").click();
  });
  const welcomeEl = $("welcome");
  const settingsEl = $("settings");
  runLoop(
    (dt, t, now) => {
      const blocked = menu.open || postcard.active || trail.isOpen || sharing.isOpen || isCaptureOpen() || !welcomeEl.classList.contains("gone") || settingsEl.classList.contains("open") || sharing.landingOpen || gate.isOpen; // [kids]
      if (!blocked) {
        player.update(dt, t, controls, env.colliders, camera, true, now);
        if (!hintGone && player.speed > 1) {
          hintGone = true;
          setTimeout(() => hint.classList.add("gone"), 2500);
        }
      } else {
        // Gentle orbit behind overlays.
        if (!welcomeEl.classList.contains("gone")) controls.yaw += dt * 0.08;
        player.update(dt, t, controls, env.colliders, camera, false, now);
      }
      setStride(blocked ? 0 : player.speed);
      if (!blocked && player.inAir && !wasInAir) {
        boing();
        live?.send({ t: "gesture", gesture: { action: "jump" } });
      }
      if (!blocked && !player.inAir && (steps !== player.stepCount || wasInAir)) {
        const { x, z } = player.pos;
        const onIce = theme.pondFrozen && Math.hypot(x - POND.x, z - POND.z) < POND.r;
        const onPath = Math.abs(Math.hypot(x, z) - RING_RADIUS) < 1.5;
        footfall(onIce ? "ice" : onPath ? "path" : theme.snowCaps ? "snow" : "grass", wasInAir);
      }
      steps = player.stepCount;
      wasInAir = player.inAir;
      trail.update(dt, t, now, !blocked, dance.active);
      // [kids] Penguin wave/dance overlay & Find-your-friends arrow update
      dance.apply(player.penguin, t, dt);
      if (friendFinder.targetId) {
        const cr = creatures.get(friendFinder.targetId);
        const c = creationsById.get(friendFinder.targetId);
        const targetPos = cr ? cr.root.position : c ? { x: c.x, z: c.z } : null;
        friendFinder.update(player.pos, controls.yaw, targetPos);
      }
      // [/kids]
      if (visitors.size > 0) {
        const k = 1 - Math.exp(-dt * 8);
        for (const v of visitors.values()) {
          const tx = v.target.x, tz = v.target.z;
          v.pos.x += (tx - v.pos.x) * k;
          v.pos.z += (tz - v.pos.z) * k;
          v.jumpTime = Math.max(0, v.jumpTime - dt);
          v.pos.y = groundHeight(v.pos.x, v.pos.z) + 10.5 * v.jumpTime * (0.62 - v.jumpTime);
          v.heading = angleLerp(v.heading, v.target.ry, k);
          v.penguin.root.position.copy(v.pos);
          v.penguin.root.rotation.y = v.heading;
          waddle(v.penguin, t, v.target.moving ? 1 : 0, v.jumpTime > 0, dt);
          v.dance.apply(v.penguin, t, dt);
        }
      }
      creatures.update(dt, t, player.pos, camera, now, player.showcase?.target ?? player.pos);
      env.update(t, dt, player.pos);
      sendPosition(now);
    },
    () => creatures.visibleLabelCount > 0,
  );

  // Debug/automation hook.
  (window as unknown as { sketchVillage: object }).sketchVillage = {
    world,
    get info() {
      return worldInfo;
    },
    theme,
    creatures,
    trail,
    visitors,
    player,
    controls,
    get capture() {
      return captureInstance;
    },
    camera,
    graphics,
    scene,
    quality,
  };
}

// Route: /w/<code> enters that village, and so does a shared drawing's link /s/<code>/<id> ([share]);
// anything else opens the home screen.
const pathCode =
  location.pathname.match(/^\/w\/([a-z0-9-]+)\/?$/)?.[1] ?? location.pathname.match(/^\/s\/([a-z0-9-]+)\/[0-9a-f-]{36}\/?$/)?.[1];
installEmojiSpacing();
if (pathCode && WORLD_ID_RE.test(pathCode)) {
  void bootVillage(pathCode);
} else {
  bootHome();
}
