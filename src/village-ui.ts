import {
  cleanName,
  makeVillageCode,
  MAX_VILLAGE_NAME_LENGTH,
  PARTICLE_KINDS,
  sanitizeThemeSettings,
  THEME_IDS,
  WORLD_ID_RE,
  type ParticleKind,
  type ThemeId,
  type ThemeSettings,
  type WorldInfo,
} from "./shared.ts";
import { THEMES } from "./theme.ts";
import {
  ApiError,
  AuthError,
  clearWorldToken,
  createWorld,
  getWorldInfo,
  setWorldToken,
  unlockWorld,
  updateWorldSettings,
} from "./net.ts";
import { oops, tap, startMusic, stopMusic } from "./audio.ts";
import { friendlyError } from "./kids.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const THEME_EMOJIS: Record<ThemeId, string> = {
  christmas: "🎄",
  winter: "❄️",
  spring: "🌸",
  summer: "☀️",
  autumn: "🍂",
  halloween: "🎃",
};

const PARTICLE_LABELS: Record<ParticleKind, string> = {
  snow: "Snow",
  petals: "Petals",
  fireflies: "Fireflies",
  leaves: "Leaves",
  none: "None",
};

/** Wires all show/hide password toggle buttons in the document. */
export function wirePasswordToggles() {
  document.querySelectorAll<HTMLButtonElement>("[data-pw-target]").forEach((btn) => {
    btn.onclick = () => {
      const target = document.getElementById(btn.dataset.pwTarget!) as HTMLInputElement | null;
      if (!target) return;
      const showing = target.type === "text";
      target.type = showing ? "password" : "text";
      btn.textContent = showing ? "Show" : "Hide";
      btn.setAttribute("aria-pressed", String(!showing));
      btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
      target.focus();
    };
  });
}

export interface ThemePickerHandle {
  getValue(): ThemeSettings;
  setValue(settings: ThemeSettings): void;
}

/**
 * Reusable preset + colour/weather override picker used on both the Create
 * Village landing screen and the in-game Village Settings panel.
 */
export function mountThemePicker(
  container: HTMLElement,
  initial: ThemeSettings,
  opts?: { idPrefix?: string; onChange?: (settings: ThemeSettings) => void },
): ThemePickerHandle {
  const prefix = opts?.idPrefix ?? "tp";
  let state: ThemeSettings = sanitizeThemeSettings(initial);

  const root = document.createElement("div");
  root.className = "theme-picker";

  // Preset swatch cards
  const grid = document.createElement("div");
  grid.className = "theme-grid";
  grid.setAttribute("role", "radiogroup");
  grid.setAttribute("aria-label", "Village theme preset");

  const presetBtns = new Map<ThemeId, HTMLButtonElement>();
  for (const id of THEME_IDS) {
    const t = THEMES[id];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "theme-card";
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", "false");
    btn.dataset.preset = id;

    const swatch = document.createElement("span");
    swatch.className = "theme-swatch";
    swatch.style.background = `linear-gradient(180deg, ${t.sky.top} 0%, ${t.sky.horizon} 62%, ${t.ground} 62%, ${t.ground} 100%)`;
    const emoji = document.createElement("span");
    emoji.className = "theme-emoji";
    emoji.setAttribute("aria-hidden", "true");
    emoji.textContent = THEME_EMOJIS[id];
    const dots = document.createElement("span");
    dots.className = "theme-dots";
    for (const c of t.accents.slice(0, 3)) {
      const dot = document.createElement("i");
      dot.style.background = c;
      dots.append(dot);
    }
    swatch.append(emoji, dots);

    const label = document.createElement("span");
    label.className = "theme-label";
    label.textContent = t.label;

    btn.append(swatch, label);
    btn.onclick = () => {
      tap();
      state = { preset: id };
      syncUI();
      opts?.onChange?.(getValue());
    };
    presetBtns.set(id, btn);
    grid.append(btn);
  }

  // Optional colour & weather overrides (tucked cleanly for grown-ups)
  const details = document.createElement("details");
  details.className = "customize-box";
  const summary = document.createElement("summary");
  summary.textContent = "🎨 Grown-ups: Colours & weather";
  details.append(summary);

  const body = document.createElement("div");
  body.className = "customize-body";

  const colorRow = document.createElement("div");
  colorRow.className = "color-row";

  function makeColorField(
    key: "skyTop" | "ground" | "accent",
    labelText: string,
    getPresetColor: (preset: ThemeId) => string,
  ) {
    const wrap = document.createElement("div");
    wrap.className = "color-field";
    const id = `${prefix}-${key}`;
    const lbl = document.createElement("label");
    lbl.htmlFor = id;
    lbl.textContent = labelText;

    const ctrl = document.createElement("div");
    ctrl.className = "color-ctrl";

    const input = document.createElement("input");
    input.type = "color";
    input.id = id;
    input.setAttribute("aria-label", `${labelText} colour`);

    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "color-reset";
    reset.textContent = "×";
    reset.title = `Reset ${labelText.toLowerCase()} colour`;
    reset.setAttribute("aria-label", `Reset ${labelText.toLowerCase()} colour`);
    reset.hidden = true;

    input.oninput = () => {
      const val = input.value.toLowerCase();
      if (val === getPresetColor(state.preset).toLowerCase()) delete state[key];
      else state[key] = val;
      reset.hidden = !state[key];
      opts?.onChange?.(getValue());
    };
    reset.onclick = () => {
      delete state[key];
      syncUI();
      opts?.onChange?.(getValue());
    };

    ctrl.append(input, reset);
    wrap.append(lbl, ctrl);
    colorRow.append(wrap);
    return { input, reset, getPresetColor };
  }

  const skyCtrl = makeColorField("skyTop", "Sky", (p) => THEMES[p].sky.top);
  const groundCtrl = makeColorField("ground", "Ground", (p) => THEMES[p].ground);
  const accentCtrl = makeColorField("accent", "Accent", (p) => THEMES[p].accents[0] ?? "#e63946");

  // Particles radio pills
  const weatherWrap = document.createElement("div");
  weatherWrap.className = "weather-field";
  const weatherLabel = document.createElement("span");
  weatherLabel.className = "weather-label";
  weatherLabel.textContent = "Weather";
  const pills = document.createElement("div");
  pills.className = "weather-pills";
  pills.setAttribute("role", "radiogroup");
  pills.setAttribute("aria-label", "Weather particles");

  const particleBtns = new Map<ParticleKind, HTMLButtonElement>();
  for (const kind of PARTICLE_KINDS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "weather-pill";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", "false");
    b.textContent = PARTICLE_LABELS[kind];
    b.onclick = () => {
      if (kind === THEMES[state.preset].particles) delete state.particles;
      else state.particles = kind;
      syncUI();
      opts?.onChange?.(getValue());
    };
    particleBtns.set(kind, b);
    pills.append(b);
  }
  weatherWrap.append(weatherLabel, pills);

  body.append(colorRow, weatherWrap);
  details.append(body);
  root.append(grid, details);
  container.replaceChildren(root);

  function syncUI() {
    for (const [id, btn] of presetBtns) {
      const active = id === state.preset;
      btn.classList.toggle("selected", active);
      btn.setAttribute("aria-checked", String(active));
    }
    const preset = THEMES[state.preset];
    skyCtrl.input.value = state.skyTop ?? preset.sky.top;
    skyCtrl.reset.hidden = !state.skyTop;
    groundCtrl.input.value = state.ground ?? preset.ground;
    groundCtrl.reset.hidden = !state.ground;
    accentCtrl.input.value = state.accent ?? preset.accents[0] ?? "#e63946";
    accentCtrl.reset.hidden = !state.accent;

    const effectiveParticles = state.particles ?? preset.particles;
    for (const [kind, b] of particleBtns) {
      const active = kind === effectiveParticles;
      b.classList.toggle("selected", active);
      b.setAttribute("aria-checked", String(active));
    }
  }

  function getValue(): ThemeSettings {
    return sanitizeThemeSettings(state);
  }

  function setValue(next: ThemeSettings) {
    state = sanitizeThemeSettings(next);
    const hasOverrides = Boolean(state.skyTop || state.ground || state.accent || state.particles);
    details.open = hasOverrides;
    syncUI();
  }

  setValue(initial);
  return { getValue, setValue };
}

/** Extracts a valid village code from either a bare code or a pasted /w/<code> link. */
export function extractVillageCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fromUrl = trimmed.match(/\/w\/([a-z0-9-]+)/i)?.[1];
  const candidate = (fromUrl ?? trimmed).toLowerCase();
  return WORLD_ID_RE.test(candidate) ? candidate : null;
}

export function markJustEntered(code: string) {
  try {
    sessionStorage.setItem("just-entered", code);
  } catch {}
}

export function consumeJustEntered(code: string): boolean {
  try {
    const val = sessionStorage.getItem("just-entered");
    if (val === code) {
      sessionStorage.removeItem("just-entered");
      return true;
    }
  } catch {}
  return false;
}

/** Sets up the landing screen (Create / Join / Continue last visited). */
export function initHomeScreen(music: Parameters<typeof startMusic>[0]) {
  document.body.classList.add("mode-home");
  const welcome = $("welcome");
  welcome.dataset.mode = "home";
  for (const sibling of document.body.children) {
    if (sibling instanceof HTMLElement && sibling !== welcome) sibling.inert = true;
  }
  welcome.classList.remove("gone");
  wirePasswordToggles();

  // Continue last visited village if stored in localStorage.
  let savedCode: string | null = null;
  try {
    const s = localStorage.getItem("world");
    if (s && WORLD_ID_RE.test(s)) savedCode = s;
  } catch {}

  if (savedCode) {
    const nameEl = $("continue-name");
    const btn = $<HTMLButtonElement>("continue-btn");
    btn.hidden = false;
    nameEl.textContent = savedCode;
    btn.onclick = () => {
      location.href = `/w/${savedCode}${location.search}`;
    };
    void getWorldInfo(savedCode)
      .then((info) => {
        nameEl.textContent = `${info.locked ? "🔒 " : ""}${info.name}`;
      })
      .catch(() => {});
  }

  const dialog = $<HTMLDialogElement>("home-dialog");
  const createForm = $<HTMLFormElement>("create-form");
  const joinForm = $<HTMLFormElement>("join-form");
  function openPanel(panel: "create" | "join" | "guide") {
    createForm.hidden = panel !== "create";
    joinForm.hidden = panel !== "join";
    $("guide").hidden = panel !== "guide";
    $("home-title").textContent = { create: "New Village", join: "Join Village", guide: "How to play" }[panel];
    dialog.showModal();
    dialog.scrollTop = 0;
    if (panel !== "guide") $(panel === "create" ? "create-name" : "join-code").focus();
  }
  $("new-village").onclick = () => openPanel("create");
  $("join-village").onclick = () => openPanel("join");
  $("title-help").onclick = () => openPanel("guide");
  $("home-back").onclick = () => dialog.close();
  dialog.onclick = (event) => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  };

  const musicButton = $("title-music");
  let musicOn = false;
  try { musicOn = localStorage.getItem("music") === "on"; } catch {}
  musicButton.setAttribute("aria-pressed", String(musicOn));
  musicButton.onclick = () => {
    musicOn = !musicOn;
    musicButton.setAttribute("aria-pressed", String(musicOn));
    try { localStorage.setItem("music", musicOn ? "on" : "off"); } catch {}
    if (musicOn) startMusic(music);
    else stopMusic();
  };
  welcome.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest(".title-screen button, #home-back")) tap();
  });
  document.addEventListener("click", (e) => {
    if (musicOn && !(e.target instanceof Element && e.target.closest("#title-music"))) startMusic(music);
  }, { once: true });

  const snow = $("snowfall");
  for (let i = 0; i < 46; i++) {
    const flake = document.createElement("i");
    flake.style.left = Math.random() * 100 + "%";
    flake.style.width = 2 + Math.random() * 5 + "px";
    flake.style.animationDuration = 8 + Math.random() * 14 + "s";
    flake.style.animationDelay = -Math.random() * 22 + "s";
    snow.append(flake);
  }

  // Theme picker (Christmas selected by default)
  const picker = mountThemePicker($("create-theme-picker"), { preset: "christmas" }, { idPrefix: "create" });

  // "/#create" (e.g. "Make my own Sketch Village" on a share landing) jumps straight to the create form.
  if (location.hash === "#create") {
    history.replaceState(null, "", `/${location.search}`);
    openPanel("create");
  }

  // Create village submit
  const createErr = $("create-error");
  const createSubmit = $<HTMLButtonElement>("create-submit");
  createForm.onsubmit = async (e) => {
    e.preventDefault();
    createErr.hidden = true;
    const nameInput = $<HTMLInputElement>("create-name");
    const pwInput = $<HTMLInputElement>("create-password");
    const name = cleanName(nameInput.value, MAX_VILLAGE_NAME_LENGTH);
    if (!name) {
      createErr.textContent = "Please give your village a name.";
      createErr.hidden = false;
      nameInput.focus();
      return;
    }

    const theme = picker.getValue();
    const password = pwInput.value || undefined;

    createSubmit.disabled = true;
    createSubmit.textContent = "✨ Building village…";
    try {
      let created: { world: WorldInfo; token?: string } | null = null;
      let code = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        code = makeVillageCode(name);
        try {
          created = await createWorld(code, { name, theme, password });
          break;
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && attempt < 2) continue;
          throw err;
        }
      }
      if (!created) throw new Error("Could not create village. Please try again.");
      if (created.token) setWorldToken(code, created.token);
      else clearWorldToken(code);
      try {
        localStorage.setItem("world", code);
      } catch {}
      markJustEntered(code);
      location.href = `/w/${code}${location.search}`;
    } catch (err) {
      oops();
      createErr.textContent = friendlyError(err, "🐧 Oops! We couldn't build that village yet. Tap to try again!");
      createErr.hidden = false;
      createSubmit.disabled = false;
      createSubmit.textContent = "Create Village";
    }
  };

  // Join village submit
  const joinErr = $("join-error");
  joinForm.onsubmit = (e) => {
    e.preventDefault();
    joinErr.hidden = true;
    const codeInput = $<HTMLInputElement>("join-code");
    const code = extractVillageCode(codeInput.value);
    if (!code) {
      joinErr.textContent = "Enter a valid village code (e.g. maple-street-a4k9) or paste its link.";
      joinErr.hidden = false;
      codeInput.focus();
      return;
    }
    try {
      localStorage.setItem("world", code);
    } catch {}
    location.href = `/w/${code}${location.search}`;
  };
}

export interface UnlockController {
  show(villageName: string, message?: string): void;
  hide(): void;
}

/** Wires the password prompt overlay for locked villages. */
export function setupUnlockModal(
  world: string,
  onUnlocked: (info: WorldInfo, token?: string) => void,
): UnlockController {
  const welcome = $("welcome");
  const titleEl = $("unlock-title");
  const msgEl = $("unlock-msg");
  const form = $<HTMLFormElement>("unlock-form");
  const pwInput = $<HTMLInputElement>("unlock-password");
  const errEl = $("unlock-error");
  const submitBtn = $<HTMLButtonElement>("unlock-submit");

  $("unlock-home").onclick = () => {
    location.href = `/${location.search}`;
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const pw = pwInput.value;
    if (!pw) {
      errEl.textContent = "Please enter the password.";
      errEl.hidden = false;
      pwInput.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = "Checking…";
    try {
      const res = await unlockWorld(world, pw);
      if (res.token) setWorldToken(world, res.token);
      pwInput.value = "";
      hide();
      onUnlocked(res.world, res.token);
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : "Wrong password.";
      errEl.hidden = false;
      pwInput.select();
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Unlock village";
    }
  };

  function show(villageName: string, message?: string) {
    document.body.classList.add("mode-locked");
    titleEl.textContent = villageName;
    msgEl.textContent = message ?? "This village is password-protected. Enter the password to come in!";
    errEl.hidden = true;
    pwInput.value = "";
    welcome.dataset.mode = "unlock";
    welcome.classList.remove("gone");
    setTimeout(() => pwInput.focus(), 50);
  }

  function hide() {
    document.body.classList.remove("mode-locked");
    welcome.classList.add("gone");
  }

  return { show, hide };
}

export interface SettingsPanelController {
  sync(info: WorldInfo): void;
}

/** Wires the in-game Village Settings side panel (rename, theme, password). */
export function setupSettingsPanel(opts: {
  world: string;
  initial: WorldInfo;
  onSaved: (
    next: WorldInfo,
    changes: { themeChanged: boolean; authChanged: boolean; token?: string },
  ) => void;
  onAuthError: () => void;
}): SettingsPanelController {
  let current = opts.initial;
  const form = $<HTMLFormElement>("settings-form");
  const nameInput = $<HTMLInputElement>("settings-name");
  const pwInput = $<HTMLInputElement>("settings-password");
  const removeWrap = $("settings-remove-wrap");
  const removeCb = $<HTMLInputElement>("settings-remove-pw");
  const statusEl = $("settings-lock-status");
  const errEl = $("settings-error");
  const saveBtn = $<HTMLButtonElement>("settings-save");

  const picker = mountThemePicker($("settings-theme-picker"), opts.initial.theme, { idPrefix: "settings" });

  removeCb.onchange = () => {
    pwInput.disabled = removeCb.checked;
    if (removeCb.checked) pwInput.value = "";
  };

  function sync(info: WorldInfo) {
    current = info;
    nameInput.value = info.name;
    picker.setValue(info.theme);
    pwInput.value = "";
    pwInput.disabled = false;
    removeCb.checked = false;
    removeWrap.hidden = !info.locked;
    statusEl.textContent = info.locked
      ? "🔒 Currently password-protected."
      : "Currently open — anyone with the link can visit.";
    pwInput.placeholder = info.locked ? "New password (leave blank to keep)" : "Set a password (optional)";
    errEl.hidden = true;
  }

  form.onsubmit = async (e) => {
    e.preventDefault();
    errEl.hidden = true;

    const name = cleanName(nameInput.value, MAX_VILLAGE_NAME_LENGTH);
    if (!name) {
      errEl.textContent = "Village name cannot be empty.";
      errEl.hidden = false;
      nameInput.focus();
      return;
    }

    const nextTheme = picker.getValue();
    const themeChanged = JSON.stringify(sanitizeThemeSettings(current.theme)) !== JSON.stringify(nextTheme);
    const patch: { name?: string; theme?: ThemeSettings; password?: string | null } = {
      name,
      theme: nextTheme,
    };

    let authChanged = false;
    if (removeCb.checked && current.locked) {
      patch.password = null;
    } else if (pwInput.value.length > 0) {
      patch.password = pwInput.value;
      authChanged = true;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
    try {
      const res = await updateWorldSettings(opts.world, patch);
      if (res.token) setWorldToken(opts.world, res.token);
      else if (!res.world.locked) clearWorldToken(opts.world);
      sync(res.world);
      opts.onSaved(res.world, { themeChanged, authChanged, token: res.token });
    } catch (err) {
      if (err instanceof AuthError) {
        opts.onAuthError();
      } else {
        errEl.textContent = err instanceof Error ? err.message : "Could not save settings.";
        errEl.hidden = false;
      }
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save changes";
    }
  };

  sync(opts.initial);
  return { sync };
}
