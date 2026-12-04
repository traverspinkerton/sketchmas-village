import { enhanceMobileCamera, setupMobileViewport, setupWebGLContextRecovery } from "./mobile.ts"; // [mobile]
import * as THREE from "three";
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { resolveTheme } from "./theme.ts";
import { buildWorld, groundHeight, POND, WORLD_RADIUS } from "./world.ts";
import { Controls, makePenguin, Player, waddle, angleLerp, raycastGround } from "./player.ts";
import { Creatures } from "./creatures.ts";
import { Capture } from "./capture.ts";
import {
  AuthError,
  clearWorldToken,
  deleteCreation,
  getWorldInfo,
  getWorldToken,
  listCreations,
  Live,
  uploadCreation,
} from "./net.ts";
import { boing, pop, sparkle, startMusic, stopMusic, tap } from "./audio.ts";
import {
  DEFAULT_THEME_SETTINGS,
  imageUrl,
  MAX_IMAGE_BYTES,
  WORLD_ID_RE,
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
import { encodeCutoutBlobs, type Cutout } from "./cutout.ts";
import { allocateSpawnSpots } from "./batch.ts";
import type { Details } from "./capture.ts";
import { Sharing } from "./share.ts"; // [share]
import { snapshotScene } from "./sharecard.ts"; // [share]
import { prettyVillageName } from "./shareTypes.ts"; // [share]
// [kids]
import "./kids.css";
import "./mobile.css"; // [mobile] after kids.css so the responsive fixes win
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
  shadowInterval: number;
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
  const qualityListeners = new Set<(tier: QualityTier) => void>(); // [mobile]
  const quality = {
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
    onChange(fn: (tier: QualityTier) => void) {
      qualityListeners.add(fn);
      return () => qualityListeners.delete(fn);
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
  let shadowFrameCounter = 0;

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
      const spec = QUALITY_TIERS[currentTier];
      if (spec.shadows && ++shadowFrameCounter >= spec.shadowInterval) {
        renderer.shadowMap.needsUpdate = true;
        shadowFrameCounter = 0;
      }
      renderer.render(scene, camera);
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
      onRestored: () => {
        contextLost = false;
        applyQuality(currentTier);
        resumeLoop();
      },
    });
    // [/mobile]
    if (!document.hidden) rafId = requestAnimationFrame(frame);
  }

  const controls = new Controls(canvas, $("joy"), $("joy-knob"));
  const myScarf = theme.accents[0] ?? "#e63946";
  const player = new Player(scene, theme, myScarf);
  player.occluders = env.occluders;
  controls.yaw = 0;
  camera.position.set(0, 4, 20);

  return { canvas, coarse, renderer, labels, scene, camera, env, controls, player, quality, runLoop };
}

/** Home / landing screen: render an orbiting background village while user creates or joins a village. */
function bootHome() {
  const theme = resolveTheme(DEFAULT_THEME_SETTINGS);
  document.title = "Sketch Village";
  const { renderer, scene, camera, env, controls, player, quality, runLoop } = createSceneBase(theme);
  initHomeScreen();

  runLoop(
    (dt, t) => {
      controls.yaw += dt * 0.08;
      player.update(dt, t, controls, env.colliders, camera, false);
      env.update(t, dt, player.pos);
    },
    () => false,
  );
  (window as unknown as { sketchVillage: object }).sketchVillage = { mode: "home", theme, player, controls, camera, renderer, scene, quality };
}

/** Active village route (/w/<code>). */
async function bootVillage(world: string) {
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
  const { canvas, coarse, renderer, scene, camera, env, controls, player, quality, runLoop } = createSceneBase(theme);

  function applyWorldInfo(info: WorldInfo) {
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
  hint.textContent = coarse ? "👈 Drag left to walk • 👆 Tap a friend!" : "⬅️⬆️⬇️➡️ Walk • Space Jump • 👆 Click a friend!";

  // [kids] Kid-friendly controllers (grown-up gate, celebrations, dance, friend compass)
  const gate = new GrownUpGate();
  const celebration = new Celebration();
  const dance = new PenguinDance();
  const friendFinder = new FriendFinder((id) => visitCreation(id));
  function syncFriendFinder(preferId?: string) {
    const token = getWorldToken(world);
    const chosen =
      (preferId ? creationsById.get(preferId) : undefined) ??
      (friendFinder.targetId ? creationsById.get(friendFinder.targetId) : undefined) ??
      [...creationsById.values()].sort((a, b) => b.createdAt - a.createdAt)[0];
    friendFinder.setTarget(chosen ? { id: chosen.id, name: chosen.name, imgSrc: imageUrl(world, chosen.id, token) } : null);
  }
  // [/kids]

  // ---------------------------------------------------------------------------
  // Creations

  const creatures = new Creatures(
    scene,
    world,
    env.colliders,
    () => {
      // [kids] Friendly chime when the penguin walks up to a friend
      pop();
    },
    quality.tier,
  );
  quality.onChange((tier) => creatures.setQualityTier(tier)); // [mobile]

  const creationsById = new Map<string, Creation>();
  function addCreation(c: Creation, celebrate: boolean, image?: HTMLCanvasElement) {
    if (creationsById.has(c.id)) return;
    creationsById.set(c.id, c);
    void creatures.add(c, { celebrate, image, faceToward: celebrate ? player.pos : undefined });
    if (celebrate) {
      sparkle();
      celebration.trigger(c.name, { artist: c.artist }); // [kids]
    }
    syncFriendFinder(celebrate ? c.id : undefined); // [kids]
    renderFriends();
  }
  function removeCreation(id: string) {
    creationsById.delete(id);
    creatures.remove(id);
    syncFriendFinder(); // [kids]
    renderFriends();
  }

  /** Clear spawn spot(s) in front of you; batches fan out in an arc. */
  function spawnSpots(count = 1): Array<{ x: number; z: number }> {
    return allocateSpawnSpots(
      { playerX: player.pos.x, playerZ: player.pos.z, yaw: controls.yaw, worldRadius: WORLD_RADIUS, pond: POND, colliders: env.colliders },
      count,
    );
  }

  async function submitDrawing(
    cut: Cutout,
    details: Details,
    options?: { spot?: { x: number; z: number }; quiet?: boolean },
  ): Promise<Creation> {
    const spot = options?.spot ?? spawnSpots(1)[0]!;
    const { image, preview } = await encodeCutoutBlobs(cut, MAX_IMAGE_BYTES);
    const creation = await uploadCreation(world, { image, preview, hint: details.hint, artist: details.artist, holiday: theme.holiday, x: spot.x, z: spot.z, aspect: cut.aspect, eyes: details.googlyEyes ? "auto" : "off" });
    addCreation(creation, true, cut.canvas);
    if (!options?.quiet) {
      // Turn to look at the newcomer.
      const toward = Math.atan2(creation.x - player.pos.x, creation.z - player.pos.z);
      player.heading = toward;
      controls.yaw = toward + Math.PI + 0.75; // over the shoulder, so you see both of you
      controls.pitch = 0.22;
      player.showcase = { target: new THREE.Vector3(creation.x, groundHeight(creation.x, creation.z), creation.z), height: creation.size, until: performance.now() + 4500 };
      // [kids] celebration.trigger() already shows the joyful "Yay! Meet <name>!" banner (avoid overlapping toast).
      void article;
    }
    return creation;
  }

  const capture = new Capture({
    onSubmit: submitDrawing,
    allocateSpots: (count) => spawnSpots(count),
    getWorldCount: () => creationsById.size,
    onToast: (html, ms) => toast(html, ms),
  });
  enhanceMobileCamera(capture); // [mobile]
  $("add").onclick = () => {
    pop();
    capture.open();
  };

  // ---------------------------------------------------------------------------
  // Visitors & live updates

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

  let live: Live | null = null;
  let ignoreAuthChangeUntil = 0;

  function promptUnlock(message?: string) {
    clearWorldToken(world);
    live?.close();
    live = null;
    // [share] Don't stack the password prompt under the share landing; "Visit this village" asks instead.
    if (sharing.landingOpen) return;
    togglePanel("settings", false);
    togglePanel("friends", false);
    togglePanel("invite", false);
    unlockModal.show(worldInfo.name, message);
  }

  function startLive() {
    live?.close();
    live = new Live(
      world,
      (m) => {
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
        onAuthError: () => {
          if (Date.now() > ignoreAuthChangeUntil) {
            promptUnlock("The village password was updated. Enter the new password to continue.");
          }
        },
      },
    );
  }

  async function loadCreations(): Promise<boolean> {
    try {
      const list = await listCreations(world);
      list.forEach((c) => addCreation(c, false));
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

  let lastSent = { x: 0, z: 0, ry: 0, moving: false, at: 0 };
  function sendPosition(now: number) {
    if (!live || now - lastSent.at < 100) return;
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
    if (!id) {
      // [mobile] Kid-friendly tap-to-walk on touch screens when tapping the ground.
      if (e.pointerType === "touch") {
        const pt = raycastGround(raycaster.ray);
        if (pt) player.setWalkTarget(pt.x, pt.z);
      }
      // [/mobile]
      return;
    }
    player.clearWalkTarget(); // [mobile]
    creatures.react(id);
    sparkle();
    const c = creationsById.get(id);
    if (c) toast(`<b>${esc(c.name)}</b>: “${esc(c.greeting)}”`);
    if (c) sharing.offer(c); // [share]
  });
  $("jump").addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    boing(); // [kids]
    controls.jumpRequested = true;
  });
  // [kids] Easy Wave/Dance button for the penguin — nearby friends jump & wave back!
  $("btn-dance").onclick = () => {
    dance.trigger();
    let waved = 0;
    for (const [cid, cr] of creatures.list) {
      if (cr.root.position.distanceTo(player.pos) < 7.5) {
        creatures.react(cid);
        waved++;
      }
    }
    toast(waved > 0 ? "👋 Yay! Your friends waved back!" : "🐧 Happy penguin dance!");
  };
  // [/kids]

  // ---------------------------------------------------------------------------
  // Panels

  function togglePanel(id: string, force?: boolean) {
    for (const p of ["friends", "invite", "settings"]) if (p !== id) $(p).classList.remove("open");
    $(id).classList.toggle("open", force);
  }
  document.querySelectorAll<HTMLElement>("[data-close]").forEach((b) => (b.onclick = () => { tap(); togglePanel(b.dataset.close!, false); }));
  $("btn-friends").onclick = () => {
    tap();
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
    onSaved: (next, { themeChanged, authChanged, token }) => {
      ignoreAuthChangeUntil = Date.now() + 4000;
      applyWorldInfo(next);
      togglePanel("settings", false);
      if (authChanged) live?.setKey(token ?? null);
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
    gate.require("open Village Settings", () => {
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
    liveModel: (id) => creatures.get(id)?.pivot ?? null,
    snapshot: () => snapshotScene(canvas, () => renderer.render(scene, camera)),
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
    closePanels: () => ["friends", "invite", "settings"].forEach((p) => togglePanel(p, false)),
    guardShare: (reason, proceed) => gate.require(reason, proceed), // [kids]
  });
  $("btn-share").onclick = () => {
    tap();
    sharing.shareVillage();
  };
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
    player.pos.set(px, groundHeight(px, pz), pz);
    player.heading = Math.atan2(at.x - px, at.z - pz); // [kids] face the friend
    controls.yaw = Math.atan2(player.pos.x - at.x, player.pos.z - at.z);
    controls.pitch = 0.2;
    player.showcase = { target: new THREE.Vector3(at.x, groundHeight(at.x, at.z), at.z), height: c.size, until: performance.now() + 2600 }; // [kids]
    togglePanel("friends", false);
    creatures.react(id);
    sparkle(); // [kids]
    syncFriendFinder(id); // [kids]
    toast(`🧭 Saying hello to <b>${esc(c.name)}</b>!`);
  }

  function renderFriends() {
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
        mainBtn.innerHTML = `<span class="friend-thumb-wrap"><img alt="" src="${imageUrl(world, c.id, token)}"></span><span class="who"><b>${esc(c.name)}</b><small>${esc(c.kind)}${c.artist ? ` · by ${esc(c.artist)}` : ""}</small></span><span class="friend-go-pill">🧭 Go see!</span>`;
        mainBtn.onclick = () => {
          tap();
          visitCreation(c.id);
        };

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
              else toast(friendlyError(err, "🐧 Couldn't remove that one. Try again?"));
            }
          });
        };
        grownRow.append(grownLabel, sharing.friendButton(c), del); // [share]
        li.append(mainBtn, grownRow);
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

  // ---------------------------------------------------------------------------
  // Main loop

  let hintGone = false;
  const welcomeEl = $("welcome");
  const settingsEl = $("settings");
  runLoop(
    (dt, t, now) => {
      const blocked = capture.isOpen || !welcomeEl.classList.contains("gone") || settingsEl.classList.contains("open") || sharing.landingOpen || gate.isOpen; // [kids]
      if (!blocked) {
        player.update(dt, t, controls, env.colliders, camera, true);
        if (!hintGone && player.speed > 1) {
          hintGone = true;
          setTimeout(() => hint.classList.add("gone"), 2500);
        }
      } else {
        // Gentle orbit behind overlays.
        controls.yaw += dt * 0.08;
        player.update(dt, t, controls, env.colliders, camera, false);
      }
      // [kids] Penguin wave/dance overlay & Find-your-friends arrow update
      dance.apply(player.penguin, t, dt);
      if (friendFinder.targetId) {
        const cr = creatures.get(friendFinder.targetId);
        const c = creationsById.get(friendFinder.targetId);
        const targetPos = cr ? cr.root.position : c ? { x: c.x, z: c.z } : null;
        friendFinder.update(player.pos, controls.yaw, targetPos);
      }
      // [/kids]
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
    },
    () => creatures.list.size > 0,
  );

  // Debug/automation hook.
  (window as unknown as { sketchVillage: object }).sketchVillage = {
    world,
    get info() {
      return worldInfo;
    },
    theme,
    creatures,
    player,
    controls,
    capture,
    camera,
    renderer,
    scene,
    quality,
  };
}

// Route: /w/<code> enters that village, and so does a shared drawing's link /s/<code>/<id> ([share]);
// anything else opens the home screen.
const pathCode =
  location.pathname.match(/^\/w\/([a-z0-9-]+)\/?$/)?.[1] ?? location.pathname.match(/^\/s\/([a-z0-9-]+)\/[0-9a-f-]{36}\/?$/)?.[1];
if (pathCode && WORLD_ID_RE.test(pathCode)) {
  void bootVillage(pathCode);
} else {
  bootHome();
}
