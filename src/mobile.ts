import type { Capture } from "./capture.ts";

/**
 * Mobile platform glue:
 *  - Orientation change & visualViewport on-screen keyboard handling (scroll focused inputs into view)
 *  - WebGL context loss / restore recovery overlay ("Tap to continue")
 *  - Graceful native camera fallback (`<input type="file" accept="image/*" capture="environment">`)
 *    when `getUserMedia` is unavailable or blocked on iOS Safari / Android Chrome
 */

let viewportWired = false;
const resizeListeners = new Set<() => void>();

function triggerResizes() {
  for (const fn of resizeListeners) fn();
}

/** Wires orientation change, visualViewport keyboard inset, and focus scroll-into-view. */
export function setupMobileViewport(onResize: () => void): () => void {
  resizeListeners.add(onResize);
  if (viewportWired) return () => resizeListeners.delete(onResize);
  viewportWired = true;

  const root = document.documentElement;
  let lastVvh = -1;
  let lastKbInset = -1;
  let lastKbOpen = false;

  function syncViewport() {
    const vv = window.visualViewport;
    const h = Math.round(vv ? vv.height : window.innerHeight);
    const kbInset = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
    if (h !== lastVvh) {
      lastVvh = h;
      root.style.setProperty("--vvh", `${h}px`);
    }
    if (kbInset !== lastKbInset) {
      lastKbInset = kbInset;
      root.style.setProperty("--kb-inset", `${kbInset}px`);
      const kbOpen = kbInset > 120;
      if (kbOpen !== lastKbOpen) {
        lastKbOpen = kbOpen;
        document.body.classList.toggle("keyboard-open", kbOpen);
      }
    }
  }

  let orientTimers: number[] = [];
  function handleOrientation() {
    for (const id of orientTimers) clearTimeout(id);
    orientTimers = [
      window.setTimeout(() => { syncViewport(); triggerResizes(); }, 0),
      window.setTimeout(() => { syncViewport(); triggerResizes(); }, 140),
      window.setTimeout(() => { syncViewport(); triggerResizes(); }, 380),
    ];
  }

  window.addEventListener("orientationchange", handleOrientation);
  screen.orientation?.addEventListener?.("change", handleOrientation);

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => {
      syncViewport();
      const active = document.activeElement as HTMLElement | null;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
        window.setTimeout(() => {
          try {
            active.scrollIntoView({ behavior: "smooth", block: "center" });
          } catch {}
        }, 80);
      }
    });
    window.visualViewport.addEventListener("scroll", syncViewport);
  }

  // Ensure focused inputs inside scrollable modals/panels are never hidden by mobile keyboards.
  document.addEventListener("focusin", (e) => {
    const el = e.target as HTMLElement | null;
    if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return;
    if ((el as HTMLInputElement).type === "range" || (el as HTMLInputElement).type === "checkbox") return;
    window.setTimeout(() => {
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {}
    }, 180);
  });

  syncViewport();
  return () => resizeListeners.delete(onResize);
}

/** Handles WebGL context loss & restoration with a friendly kid-safe "Tap to continue" overlay. */
export function setupWebGLContextRecovery(
  canvas: HTMLCanvasElement,
  opts: { onLost: () => void; onRestored: () => void },
) {
  let overlay: HTMLElement | null = null;
  let lost = false;

  function ensureOverlay(): HTMLElement {
    if (overlay) return overlay;
    const el = document.createElement("div");
    el.className = "webgl-lost-overlay";
    el.setAttribute("role", "alertdialog");
    el.setAttribute("aria-modal", "true");
    el.innerHTML = `
      <div class="webgl-lost-card">
        <div class="webgl-lost-icon" aria-hidden="true">✨</div>
        <h3>The village took a quick nap!</h3>
        <p>Tap below to wake it right back up.</p>
        <button type="button" class="big-btn full">Tap to continue</button>
      </div>`;
    const btn = el.querySelector("button")!;
    btn.onclick = () => {
      if (!lost) {
        el.classList.remove("show");
        return;
      }
      // Try WebGL restore first if available; otherwise reload cleanly.
      const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
      if (gl && !gl.isContextLost()) {
        lost = false;
        el.classList.remove("show");
        opts.onRestored();
        return;
      }
      btn.textContent = "Waking up…";
      window.setTimeout(() => {
        if (lost) location.reload();
      }, 650);
    };
    document.body.append(el);
    overlay = el;
    return el;
  }

  canvas.addEventListener(
    "webglcontextlost",
    (e) => {
      e.preventDefault();
      lost = true;
      opts.onLost();
      const el = ensureOverlay();
      const btn = el.querySelector("button");
      if (btn) btn.textContent = "Tap to continue";
      el.classList.add("show");
    },
    false,
  );

  canvas.addEventListener(
    "webglcontextrestored",
    () => {
      lost = false;
      overlay?.classList.remove("show");
      opts.onRestored();
    },
    false,
  );
}

/**
 * Adds a native camera capture fallback (`<input type="file" accept="image/*" capture="environment">`)
 * when live getUserMedia isn't available on mobile browsers (e.g. HTTP or camera denied).
 */
export function enhanceMobileCamera(capture: Capture) {
  const finderWrap = document.querySelector<HTMLElement>(".finder-wrap");
  const cameraMsg = document.getElementById("camera-msg");
  if (!finderWrap || !cameraMsg) return;

  const nativeInput = document.createElement("input");
  nativeInput.type = "file";
  nativeInput.accept = "image/*";
  nativeInput.setAttribute("capture", "environment");
  nativeInput.hidden = true;
  nativeInput.onchange = () => {
    const files = nativeInput.files ? Array.from(nativeInput.files) : [];
    nativeInput.value = "";
    if (files.length) void capture.ingestFiles(files);
  };

  const fallbackBtn = document.createElement("button");
  fallbackBtn.type = "button";
  fallbackBtn.className = "big-btn small camera-fallback-btn";
  fallbackBtn.textContent = "Take a photo";
  fallbackBtn.hidden = true;
  fallbackBtn.onclick = () => nativeInput.click();

  finderWrap.append(nativeInput, fallbackBtn);

  const syncFallback = () => {
    const text = cameraMsg.textContent ?? "";
    const failed = !cameraMsg.hidden && /instead/i.test(text);
    fallbackBtn.hidden = !failed;
  };

  const observer = new MutationObserver(syncFallback);
  observer.observe(cameraMsg, { attributes: true, childList: true, characterData: true, subtree: true });
  syncFallback();
}
