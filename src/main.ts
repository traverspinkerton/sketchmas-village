import * as THREE from "three";
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import QRCode from "qrcode";
import { resolveTheme } from "./theme.ts";
import { buildWorld, groundHeight, POND, WORLD_RADIUS } from "./world.ts";
import { Controls, makePenguin, Player, waddle, angleLerp } from "./player.ts";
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
import { pop, sparkle, startMusic, stopMusic } from "./audio.ts";
import {
  DEFAULT_THEME_SETTINGS,
  imageUrl,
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
import type { Cutout } from "./cutout.ts";
import type { Details } from "./capture.ts";
import { Sharing } from "./share.ts"; // [share]
import { snapshotScene } from "./sharecard.ts"; // [share]
import { prettyVillageName } from "./shareTypes.ts"; // [share]

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function createSceneBase(theme: ReturnType<typeof resolveTheme>) {
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.sky.top);
  document.body.style.background = theme.fog;

  const canvas = $<HTMLCanvasElement>("scene");
  const coarse = matchMedia("(pointer: coarse)").matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, coarse ? 1.75 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.3;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const labels = new CSS2DRenderer({ element: $("labels") });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 900);

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.fov = w < h ? 68 : 55;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  resize();

  const env = buildWorld(scene, theme);
  const controls = new Controls(canvas, $("joy"), $("joy-knob"));
  const myScarf = theme.accents[0] ?? "#e63946";
  const player = new Player(scene, theme, myScarf);
  player.occluders = env.occluders;
  controls.yaw = 0;
  camera.position.set(0, 4, 20);

  return { canvas, coarse, renderer, labels, scene, camera, env, controls, player };
}

/** Home / landing screen: render an orbiting background village while user creates or joins a village. */
function bootHome() {
  const theme = resolveTheme(DEFAULT_THEME_SETTINGS);
  document.title = "Sketch Village";
  const { renderer, labels, scene, camera, env, controls, player } = createSceneBase(theme);
  initHomeScreen();

  const timer = new THREE.Timer();
  timer.connect(document);
  function frame() {
    requestAnimationFrame(frame);
    timer.update();
    const dt = Math.min(0.05, timer.getDelta());
    const t = timer.getElapsed();
    controls.yaw += dt * 0.08;
    player.update(
      dt,
      t,
      { ...controls, intent: () => ({ x: 0, y: 0, run: false }), jumpRequested: false } as Controls,
      env.colliders,
      camera,
    );
    env.update(t, dt, player.pos);
    renderer.render(scene, camera);
    labels.render(scene, camera);
  }
  frame();
  (window as unknown as { sketchVillage: object }).sketchVillage = { mode: "home", theme, player, controls, camera };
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
  const { canvas, coarse, renderer, labels, scene, camera, env, controls, player } = createSceneBase(theme);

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
      toast("Couldn't reach the village. Is the server running?");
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
    if (!id) return;
    creatures.react(id);
    sparkle();
    const c = creationsById.get(id);
    if (c) toast(`<b>${esc(c.name)}</b>: “${esc(c.greeting)}”`);
    if (c) sharing.offer(c); // [share]
  });
  $("jump").addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    controls.jumpRequested = true;
  });

  // ---------------------------------------------------------------------------
  // Panels

  function togglePanel(id: string, force?: boolean) {
    for (const p of ["friends", "invite", "settings"]) if (p !== id) $(p).classList.remove("open");
    $(id).classList.toggle("open", force);
  }
  document.querySelectorAll<HTMLElement>("[data-close]").forEach((b) => (b.onclick = () => togglePanel(b.dataset.close!, false)));
  $("btn-friends").onclick = () => togglePanel("friends");
  $("btn-invite").onclick = async () => {
    togglePanel("invite");
    await QRCode.toCanvas($<HTMLCanvasElement>("qr"), location.origin + `/w/${world}`, { width: 400, margin: 1, color: { dark: "#2a2c48", light: "#ffffff" } });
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
    settingsPanel.sync(worldInfo);
    togglePanel("settings");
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
    location.href = `/${location.search}`;
  };
  $("enter-home").onclick = () => {
    location.href = `/${location.search}`;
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
  });
  $("btn-share").onclick = () => sharing.shareVillage();
  // [/share]

  /** Walk up to a drawing (♥ list "Visit", and arriving from a share link). */
  function visitCreation(id: string) {
    const c = creationsById.get(id);
    if (!c) return;
    const cr = creatures.get(id);
    const at = cr ? cr.root.position : new THREE.Vector3(c.x, 0, c.z);
    const len = Math.hypot(at.x, at.z);
    const dx = len > 0.1 ? at.x / len : 0, dz = len > 0.1 ? at.z / len : -1;
    const px = at.x - dx * 3.5, pz = at.z - dz * 3.5;
    player.pos.set(px, groundHeight(px, pz), pz);
    controls.yaw = Math.atan2(player.pos.x - at.x, player.pos.z - at.z);
    togglePanel("friends", false);
    creatures.react(id);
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
        li.innerHTML = `<img alt="" src="${imageUrl(world, c.id, token)}"><div class="who"><b>${esc(c.name)}</b><small>${esc(c.kind)}${c.artist ? ` · by ${esc(c.artist)}` : ""}</small></div>`;
        const visit = document.createElement("button");
        visit.className = "visit";
        visit.textContent = "Visit";
        visit.onclick = () => visitCreation(c.id);
        const del = document.createElement("button");
        del.textContent = "Remove";
        del.onclick = async () => {
          if (!confirm(`Say goodbye to ${c.name}?`)) return;
          try {
            await deleteCreation(world, c.id);
            removeCreation(c.id);
          } catch (err) {
            if (err instanceof AuthError) promptUnlock("Please unlock this village to continue.");
            else toast("Couldn't remove that one. Try again?");
          }
        };
        li.append(visit, sharing.friendButton(c), del); // [share]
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

  const timer = new THREE.Timer();
  timer.connect(document);
  let hintGone = false;
  function frame() {
    requestAnimationFrame(frame);
    timer.update();
    const dt = Math.min(0.05, timer.getDelta());
    const t = timer.getElapsed();
    const blocked =
      capture.isOpen || !$("welcome").classList.contains("gone") || $("settings").classList.contains("open") || sharing.landingOpen;
    if (!blocked) {
      player.update(dt, t, controls, env.colliders, camera);
      if (!hintGone && player.speed > 1) {
        hintGone = true;
        setTimeout(() => hint.classList.add("gone"), 2500);
      }
    } else {
      // Gentle orbit behind overlays.
      controls.yaw += dt * 0.08;
      player.update(dt, t, { ...controls, intent: () => ({ x: 0, y: 0, run: false }), jumpRequested: false } as Controls, env.colliders, camera);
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
    sendPosition(performance.now());
    renderer.render(scene, camera);
    labels.render(scene, camera);
  }
  frame();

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
