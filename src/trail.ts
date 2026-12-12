import * as THREE from "three";
import { groundHeight, type Collider } from "./world.ts";
import { merged, paint, star } from "./village-geometry.ts";
import { type Player, type Controls, angleLerp } from "./player.ts";
import { getCharacterMeta } from "./characters.ts";
import { starChime, tap, cheer } from "./audio.ts";
import type { CharacterId } from "./shared.ts";
import "./trail.css";

type Point = { x: number; z: number };
type Visitor = { pos: Point; character: CharacterId; color: string };
export type Stop = Point & { name: string; task: "wave" | "jump" | "visit" };
const stops: Stop[] = [
  { name: "Village Square", x: -5, z: 6, task: "visit" },
  { name: "Pondside", x: -19, z: 9, task: "jump" },
  { name: "Windmill Hill", x: -17, z: -24, task: "wave" },
  { name: "North Cottage", x: 9, z: -21, task: "jump" },
  { name: "Sunrise Lane", x: 20, z: 10, task: "wave" },
];

const instruction = { visit: "Walk to the star", jump: "Jump by the star", wave: "Wave to the star" };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);

// Theme-dependent decorations can occupy a stop. Search concentric rings nearby.
export function clearStop(stop: Stop, props: Collider[]) {
  for (let radius = 0; radius <= 8; radius += 0.5) {
    for (let i = 0; i < 16; i++) {
      const x = stop.x + radius * Math.cos(i * Math.PI / 8);
      const z = stop.z + radius * Math.sin(i * Math.PI / 8);
      if (props.every(c => Math.hypot(x - c.x, z - c.z) > c.r + 1.4)) return { ...stop, x, z };
    }
  }
  return stop;
}

function starModel() {
  const parts = [paint(star(0.69, 0.23), "#ffbf16"), paint(star(0.57, 0.13).translate(0, 0, 0.1), "#ffeb54")];
  for (const side of [-1, 1]) {
    parts.push(paint(new THREE.SphereGeometry(0.054, 8, 6).scale(0.9, 1.65, 0.7).translate(0.128 * side, 0.035, 0.203), "#452039"));
    parts.push(paint(new THREE.SphereGeometry(0.052, 8, 5).scale(1.3, 0.6, 0.4).translate(0.207 * side, -0.059, 0.201), "#ff8352"));
  }
  parts.push(paint(new THREE.TorusGeometry(0.06, 0.014, 5, 12, Math.PI).rotateZ(Math.PI).translate(0, -0.05, 0.207), "#452039"));
  return new THREE.Mesh(merged(parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.37, emissive: "#4a2704" }));
}

const icon = '<svg viewBox="0 0 36 36" aria-hidden="true"><path d="M18 3 23 12 34 14 26 22 28 33 18 28 8 33 10 22 2 14 13 12Z" fill="#ffda34" stroke="#e8911d" stroke-width="3" stroke-linejoin="round"/><path d="M12 16 15 15 18 9" fill="none" stroke="#fff8bd" stroke-width="2.5" stroke-linecap="round"/></svg>';
const percent = (v: number) => (v + 50) + "%";
const locate = (el: HTMLElement, pt: Point) => {
  el.style.left = percent(pt.x);
  el.style.top = percent(pt.z);
};

function mapArt(snow: boolean) {
  const pine = (x: number, y: number) => `<g transform="translate(${x} ${y})"><path d="M0 3v9" stroke="#96634a" stroke-width="4"/><path d="M0-13 -9 5Q0 10 9 5Z" fill="#429d84" stroke="#217979" stroke-width="2"/><path d="M0-14 -7-2Q0 2 7-2Z" fill="${snow ? "white" : "#90d577"}"/></g>`;
  const house = (x: number, y: number, color: string) => `<g transform="translate(${x} ${y})"><rect x="-13" y="-9" width="26" height="22" rx="4" fill="#fff2cf" stroke="#af775d" stroke-width="3"/><path d="M-15-4 0-17 15-4Z" fill="${color}" stroke="${color}" stroke-width="6" stroke-linejoin="round"/><path d="M-4 13V4Q0-1 4 4V13Z" fill="#925039"/></g>`;
  return `<svg viewBox="-200 -200 400 400" class="paper-map" aria-hidden="true">
    <circle r="190" fill="${snow ? "#e5f6fc" : "#d9efad"}" stroke="#fff9e9" stroke-width="6"/>
    <path d="M-106-44 0 0 38-109 M-43 106 0 0 103 49" stroke="#ebc795" stroke-width="12" fill="none" stroke-linecap="round"/>
    <circle r="68" fill="none" stroke="#ebc795" stroke-width="14"/>
    <circle r="68" fill="none" stroke="#fff2d2" stroke-width="3" stroke-dasharray="4 7"/>
    <ellipse cx="-104" cy="36" rx="27" ry="23" fill="#70d5f2" stroke="#b4eafb" stroke-width="5"/>
    <path d="M-119 33q6-5 14 0t14 0" stroke="white" fill="none" stroke-width="3"/>
    ${Array.from({ length: 27 }, (_, i) => pine(Math.cos(i * 2.4) * (149 + i % 4 * 6), Math.sin(i * 2.4) * (149 + i % 4 * 6))).join("")}
    ${house(-103,-44,"#8070d8")}${house(38,-109,"#e95947")}${house(103,49,"#ed8e3e")}${house(-43,106,"#008a93")}
    <g transform="translate(-76 -116)"><path d="M-10 15 -6-7H6L10 15Z" fill="#fbb954"/><path d="M-11-12 11 12M11-12-11 12" stroke="#bb6243" stroke-width="5" stroke-linecap="round"/><circle r="4" fill="white"/></g>
    <circle r="19" fill="#56b695" stroke="white" stroke-width="3"/>${pine(0,0)}
    <text x="166" y="-159" font-family="Fredoka" font-size="19" font-weight="700" fill="#2e759c">N</text>
    <path d="m172-152-8 24 8-4 8 4Z" fill="#ed5357"/>
  </svg>`;
}

interface TrailHost {
  world: string;
  scene: THREE.Scene;
  props: Collider[];
  controls: Controls;
  player: Player;
  visitors: Map<string, Visitor>;
  snow: boolean;
  online(): boolean;
  celebrate(stop: Point): void;
  rally(): void;
  closePanels(): void;
}

export function createTrail(host: TrailHost) {
  const { player, scene, controls, visitors } = host;
  const key = "star-trail-v1:" + host.world;
  const locations = stops.map(stop => clearStop(stop, host.props));
  const all = (1 << locations.length) - 1;
  let found = 0;
  let equipped = true;
  // Replays never overwrite the completed trail or the player's companion.
  let trialStart: number | null = null;
  let best = 0;
  const formatTime = (ms: number) => (ms / 1000).toFixed(1) + "s";
  try {
    best = Number(localStorage.getItem(key + ":best")) || 0;
    found = Number(localStorage.getItem(key)) & all;
    equipped = localStorage.getItem(key + ":companion") !== "off";
  } catch {}
  const collected = (i: number) => !!(found & (1 << i));
  const total = () => locations.filter((_, i) => collected(i)).length;
  const template = starModel();
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.63, 0.04, 6, 32), new THREE.MeshBasicMaterial({ color: "#ffce35" }));
  halo.rotation.x = Math.PI / 2;
  const markers = locations.map((loc, i) => {
    const model = template.clone();
    const ring = halo.clone();
    const y = groundHeight(loc.x, loc.z);
    ring.position.set(loc.x, y + 0.095, loc.z);
    model.position.set(loc.x, y + 1, loc.z);
    model.userData.stop = i;
    scene.add(model, ring);
    return { model, ring, y };
  });
  const buddy = template.clone();
  buddy.scale.setScalar(0.58);
  buddy.position.copy(player.pos);
  scene.add(buddy);
  const mount = document.createElement("div");
  mount.className = "trail-ui";
  mount.innerHTML = `
    <button class="map-launch" aria-haspopup="dialog" title="Star Trail (M)">
      <svg viewBox="0 0 50 44" aria-hidden="true"><path d="M3 9 18 3 32 9 47 3V35L32 41 18 35 3 41Z" fill="#89dfc1" stroke="#185780" stroke-width="3" stroke-linejoin="round"/><path d="M18 5 32 11V39L18 33Z" fill="#fff2b5"/><path d="M8 32Q17 17 24 25T38 18" fill="none" stroke="#206988" stroke-width="3" stroke-dasharray="3 3"/><path d="M37 23Q20 6 37 5Q54 6 37 23Z" fill="#ee424c"/><circle cx="37" cy="12" r="3.5" fill="white"/></svg>
      <span class="trail-label">Star Trail</span><b>${icon}<span></span></b>
    </button>
    <button class="trail-tip" hidden></button>
    <button class="meet-tip" hidden></button>
    <dialog id="trail-map" aria-labelledby="trail-title">
      <button class="book-close" aria-label="Close map">×</button>
      <h2 id="trail-title">Star Trail</h2>
      <div class="trail-score"></div>
      <div class="trail-land">${mapArt(host.snow)}<i class="you-pin"></i></div>
      <div class="trail-legend"><i></i> You <span class="trail-online"></span></div>
      <div class="trail-detail" aria-live="polite"></div>
      <button class="trial-toggle" hidden></button>
      <div class="trail-actions"><button class="rally">Meet here</button><button class="travel"></button></div>
    </dialog>`;
  document.body.append(mount);
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => mount.querySelector<T>(selector)!;
  const dialog = el<HTMLDialogElement>("dialog");
  const launch = el<HTMLButtonElement>(".map-launch");
  const travel = el<HTMLButtonElement>(".travel");
  const map = el(".trail-land");
  const tip = el<HTMLButtonElement>(".trail-tip");
  const meet = el<HTMLButtonElement>(".meet-tip");
  const you = el(".you-pin");
  const pins = new Map<string, HTMLButtonElement>();
  const rally = el<HTMLButtonElement>(".rally");
  const trial = el<HTMLButtonElement>(".trial-toggle");
  const label = el(".trail-label");
  let selected = 0;
  let selectedVisitor: string | undefined;
  let guiding: Point | null = null;
  let nearby = -1;
  let meetTimer = 0;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const buttons = locations.map((stop, i) => {
    const btn = document.createElement("button");
    btn.className = "star-pin";
    locate(btn, stop);
    btn.onclick = () => { tap(); selected = i; selectedVisitor = undefined; refresh(); };
    map.append(btn);
    return btn;
  });

  function refresh() {
    const count = total();
    el(".map-launch b span").textContent = count + "/" + locations.length;
    launch.setAttribute("aria-label", `Star Trail map, ${count} of ${locations.length} stars`);
    trial.hidden = found !== all && trialStart === null;
    trial.textContent = trialStart === null ? "Start time trial" : "End time trial";
    const score = el(".trail-score");
    if (trialStart !== null) score.textContent = "Find all five stars as fast as you can!";
    else if (found === all) score.textContent = best ? "Best time · " + formatTime(best) : "You earned a star buddy!";
    else score.textContent = `Find ${locations.length - count} more ${count === locations.length - 1 ? "star" : "stars"} to earn a star buddy`;
    buttons.forEach((btn, i) => {
      btn.classList.toggle("found", collected(i));
      btn.setAttribute("aria-pressed", String(!selectedVisitor && selected === i));
      btn.setAttribute("aria-label", locations[i]!.name + (collected(i) ? ", found" : ""));
      btn.innerHTML = collected(i) ? "✓" : icon;
      const { model, ring } = markers[i]!;
      model.visible = ring.visible = !collected(i);
    });
    const stop = locations[selected]!;
    const visitor = selectedVisitor && visitors.get(selectedVisitor);
    const detail = el(".trail-detail");
    if (visitor) {
      detail.textContent = getCharacterMeta(visitor.character).label + " is here!";
      travel.textContent = "Walk together";
    } else if (found === all) {
      detail.textContent = "Your little star can follow you everywhere.";
      travel.textContent = equipped ? "Let star rest" : "Bring star along";
    } else {
      detail.textContent = stop.name + " · " + (collected(selected) ? "Star found!" : instruction[stop.task]);
      travel.textContent = "Walk there";
    }
    buddy.visible = equipped && (found === all || trialStart !== null);
    label.textContent = trialStart === null ? "Star Trail" : "Go!";
  }

  function walk(pt: Point) {
    guiding = { x: pt.x, z: pt.z };
    player.showcase = null;
    player.setWalkTarget(pt.x, pt.z);
    if (dialog.open) dialog.close();
  }
  travel.onclick = () => {
    tap();
    const friend = selectedVisitor && visitors.get(selectedVisitor);
    if (friend) walk(friend.pos);
    else if (found === all) {
      equipped = !equipped;
      try { localStorage.setItem(key + ":companion", equipped ? "on" : "off"); } catch {}
      refresh();
      dialog.close();
    } else walk(locations[selected]!);
  };
  function syncPlayers() {
    locate(you, player.pos);
    for (const [id, btn] of pins) if (!visitors.has(id)) {
      btn.remove();
      pins.delete(id);
      if (selectedVisitor === id) { selectedVisitor = undefined; refresh(); }
    }
    for (const [id, visitor] of visitors) {
      let btn = pins.get(id);
      if (!btn) {
        btn = document.createElement("button");
        btn.className = "visitor-pin";
        btn.onclick = () => { tap(); selectedVisitor = id; refresh(); };
        pins.set(id, btn);
        map.append(btn);
      }
      const meta = getCharacterMeta(visitor.character);
      if (btn.textContent !== meta.emoji) {
        btn.textContent = meta.emoji;
        btn.setAttribute("aria-label", "Walk to " + meta.label);
      }
      btn.style.borderColor = visitor.color;
      locate(btn, visitor.pos);
    }
    const status = host.online() ? visitors.size ? `${visitors.size} playing with you` : "Exploring solo" : "Reconnecting…";
    if (el(".trail-online").textContent !== status) el(".trail-online").textContent = status;
    rally.hidden = !visitors.size;
  }
  function open() {
    if (dialog.open) return;
    host.closePanels();
    tap();
    selectedVisitor = undefined;
    selected = Math.max(0, locations.findIndex((_, i) => !collected(i)));
    refresh();
    syncPlayers();
    dialog.showModal();
  }
  launch.onclick = open;
  el(".book-close").onclick = () => dialog.close();
  rally.onclick = () => {
    host.rally();
    dialog.close();
  };
  function invite(id: string) {
    const friend = visitors.get(id);
    if (!friend) return;
    meet.hidden = false;
    meet.textContent = getCharacterMeta(friend.character).label + " wants to meet · Walk over";
    meet.onclick = () => {
      const visitor = visitors.get(id);
      if (visitor) walk(visitor.pos);
      meet.hidden = true;
    };
    clearTimeout(meetTimer);
    meetTimer = window.setTimeout(() => meet.hidden = true, 8000);
  }

  let messageUntil = 0;
  trial.onclick = () => {
    tap();
    const starting = trialStart === null;
    trialStart = starting ? performance.now() : null;
    found = starting ? 0 : all;
    nearby = -1;
    messageUntil = 0;
    tip.hidden = true;
    tip.classList.remove("won");
    if (starting) {
      player.clearWalkTarget();
      player.showcase = null;
      player.pos.set(0, groundHeight(0, 11), 11);
      player.vel.set(0, 0, 0);
      controls.yaw = 0.43;
      controls.pitch = 0.2;
      controls.distance = 7;
    }
    refresh();
    dialog.close();
  };
  function collect(i: number, now: number) {
    found |= 1 << i;
    let result = "Star buddy unlocked!";
    if (trialStart === null) {
      try { localStorage.setItem(key, String(found)); } catch {}
    } else if (found === all) {
      const elapsed = now - trialStart;
      trialStart = null;
      result = "Finished in " + formatTime(elapsed);
      if (!best || elapsed < best) {
        best = elapsed;
        result = "New best! " + formatTime(best);
        try { localStorage.setItem(key + ":best", String(best)); } catch {}
      }
    }
    refresh();
    host.celebrate(locations[i]!);
    if (found === all) {
      buddy.position.copy(player.pos);
      cheer();
    } else starChime(total() - 1);
    tip.textContent = found === all ? result : `★ ${locations[i]!.name} · ${total()} / ${locations.length}`;
    tip.hidden = false;
    tip.onclick = open;
    tip.classList.add("won");
    messageUntil = now + 2800;
    nearby = -1;
  }
  refresh();
  let lastSync = 0;
  const to = new THREE.Vector3();
  function update(dt: number, t: number, now: number, playing: boolean, waving: boolean) {
    if (trialStart !== null) {
      const elapsed = formatTime(Math.max(0, now - trialStart));
      if (label.textContent !== elapsed) label.textContent = elapsed;
    }
    if (dialog.open && now - lastSync > 125) { syncPlayers(); lastSync = now; }
    if (guiding && playing) {
      const dx = player.pos.x - guiding.x, dz = player.pos.z - guiding.z;
      if (!player.walkingToTarget || dx * dx + dz * dz < 3) guiding = null;
      else if (!reduced.matches) controls.yaw = angleLerp(controls.yaw, Math.atan2(dx, dz), 1 - Math.exp(-dt * 3));
    }
    if (buddy.visible) {
      to.set(player.pos.x + Math.cos(controls.yaw) * 1.13, player.pos.y + 1.82 + Math.sin(t * 3) * 0.12,
        player.pos.z - Math.sin(controls.yaw) * 1.13);
      buddy.position.lerp(to, 1 - Math.exp(-dt * 6));
      buddy.rotation.set(0, controls.yaw, 0.17 * Math.sin(t * 3));
    }
    let close = -1;
    for (let i = 0; i < markers.length; i++) {
      const { model, ring, y } = markers[i]!;
      if (!model.visible) continue;
      const phase = t * 2.6 + i;
      model.position.y = y + 1.22 + (reduced.matches ? 0 : Math.sin(phase) * 0.15);
      model.rotation.set(0, controls.yaw, Math.sin(phase * 0.7) * 0.13);
      ring.scale.setScalar(1 + Math.sin(phase) * 0.1);
      if (distance(player.pos, locations[i]!) < 2.35) close = i;
    }
    if (!playing) return;
    if (close >= 0) {
      const task = locations[close]!.task;
      if (task === "visit" || (task === "wave" ? waving : player.inAir)) {
        collect(close, now);
        return;
      }
    }
    if (now < messageUntil && close < 0) return;
    if (nearby === close && !messageUntil) return;
    messageUntil = 0;
    nearby = close;
    tip.hidden = close < 0;
    tip.classList.remove("won");
    if (close >= 0) {
      const task = locations[close]!.task;
      tip.textContent = instruction[task] + "!";
      tip.onclick = () => task === "jump" ? controls.jumpRequested = true : document.getElementById("btn-dance")!.click();
    }
  }

  function pick(ray: THREE.Raycaster) {
    const hit = ray.intersectObjects(markers.filter(m => m.model.visible).map(m => m.model), false)[0];
    if (!hit) return false;
    const index = hit.object.userData.stop as number;
    if (nearby === index && !tip.hidden) tip.click();
    else walk(locations[index]!);
    return true;
  }
  return { open, update, invite, pick, get isOpen() { return dialog.open; }, get count() { return total(); } };
}
