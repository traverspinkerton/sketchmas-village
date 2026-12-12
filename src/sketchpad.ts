type Point = { x: number; y: number };
type Stroke = { tool: "pen"; ink: string; width: number; points: Point[] };
type Action = Stroke | { tool: "fill"; ink: string; spans: number[] } | { tool: "clear" };

/** Four-way flood from the tap, keeping spans so undo/redo never reruns
 * the search or keeps an entire bitmap per action. Open white regions are
 * the paper itself. Leave it white so the cutout keeps its silhouette. */
function fillRegion(image: ImageData, point: Point): number[] {
  const { width: w, height: h, data } = image;
  const x = Math.floor(point.x), y = Math.floor(point.y);
  if (x < 0 || x >= w || y < 0 || y >= h) return [];
  const first = y * w + x;
  const [r, g, b] = data.subarray(first * 4, first * 4 + 3);
  const paper = Math.min(r!, g!, b!) > 235;
  const seen = new Uint8Array(w * h);
  const stack = [first];
  const spans: number[] = [];
  function match(i: number) {
    const p = i * 4;
    return !seen[i] && Math.max(
      Math.abs(data[p]! - r!), Math.abs(data[p + 1]! - g!), Math.abs(data[p + 2]! - b!),
    ) < 48;
  }
  while (stack.length) {
    const i = stack.pop()!;
    if (seen[i]) continue;
    const row = Math.floor(i / w), start = row * w, end = start + w;
    let left = i, right = i;
    while (left > start && match(left - 1)) left--;
    while (right + 1 < end && match(right + 1)) right++;
    if (paper && (left === start || right === end - 1 || !row || row === h - 1)) return [];
    spans.push(left - start, row, right - left + 1);
    seen.fill(1, left, right + 1);
    for (const delta of [-w, w]) {
      if (left + delta < 0 || right + delta >= seen.length) continue;
      let inside = false;
      for (let j = left; j <= right; j++) {
        const next = match(j + delta);
        if (next && !inside) stack.push(j + delta);
        inside = next;
      }
    }
  }
  return spans;
}

const colors = {
  Midnight: "#202844", Red: "#ed3547", Orange: "#ff8124", Yellow: "#ffce17",
  Green: "#32b459", Blue: "#2095ee", Purple: "#874de5", Pink: "#ff64ac", Eraser: "#ffffff",
};

export function setupSketchpad(submit: (paper: HTMLCanvasElement, edit: boolean, reset: () => void) => void) {
  const paper = document.querySelector<HTMLCanvasElement>("#paper")!;
  const ctx = paper.getContext("2d", { alpha: false })!;
  const palette = document.getElementById("palette")!;
  const size = document.querySelector<HTMLInputElement>("#brush-size")!;
  const undo = document.querySelector<HTMLButtonElement>("#undo-stroke")!;
  const redo = document.querySelector<HTMLButtonElement>("#redo-stroke")!;
  const fill = document.querySelector<HTMLButtonElement>("#fill-shape")!;
  const style = document.querySelector<HTMLButtonElement>("#sketch-style")!;
  const hint = document.getElementById("sketch-hint")!;
  const clear = document.querySelector<HTMLButtonElement>("#clear-paper")!;
  const send = document.querySelector<HTMLButtonElement>("#sketch-send")!;
  let ink = colors.Midnight;
  let pointer: number | null = null;
  let active: Stroke | null = null;
  const actions: Action[] = [];
  const future: Action[] = [];
  const filling = () => fill.getAttribute("aria-pressed") === "true";
  function toggleFill(enabled: boolean) {
    fill.setAttribute("aria-pressed", String(enabled));
    paper.style.cursor = enabled ? "cell" : "crosshair";
    size.disabled = enabled;
    hint.textContent = "Tap inside a closed shape to fill it.";
    hint.hidden = !enabled;
  }
  fill.onclick = () => toggleFill(!filling());

  const tip = document.querySelector<HTMLElement>(".tip-size")!;
  function previewBrush() {
    tip.style.setProperty("--diameter", Math.max(4, size.valueAsNumber * paper.clientWidth / paper.width) + "px");
    tip.style.setProperty("--ink-color", ink);
  }
  size.oninput = previewBrush;
  new ResizeObserver(previewBrush).observe(paper);

  for (const [name, color] of Object.entries(colors)) {
    const button = document.createElement("button");
    button.setAttribute("aria-label", name);
    button.title = name;
    button.style.background = color;
    if (color === colors.Eraser) button.textContent = "⌫";
    button.setAttribute("aria-pressed", String(ink === color));
    button.onclick = () => {
      palette.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-pressed", "true");
      ink = color;
      previewBrush();
    };
    palette.append(button);
  }

  function line(stroke: Stroke, from: Point, to: Point) {
    if (from === to) {
      ctx.fillStyle = stroke.ink;
      ctx.beginPath();
      ctx.arc(from.x, from.y, stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.strokeStyle = stroke.ink;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }

  function updateTools() {
    undo.disabled = !actions.length;
    redo.disabled = !future.length;
    clear.disabled = style.disabled = send.disabled = !actions.length || actions.at(-1)?.tool === "clear";
  }

  function paint(action: Action) {
    if (action.tool === "clear") {
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, paper.width, paper.height);
    } else if (action.tool === "fill") {
      ctx.fillStyle = action.ink;
      const { spans } = action;
      for (let i = 0; i < spans.length; i += 3) ctx.fillRect(spans[i]!, spans[i + 1]!, spans[i + 2]!, 1);
    } else {
      action.points.forEach((p, i) => line(action, action.points[i - 1] ?? p, p));
    }
  }

  function add(action: Action) {
    future.length = 0;
    actions.push(action);
    paint(action);
    updateTools();
  }

  function reset() {
    actions.length = future.length = 0;
    toggleFill(false);
    paint({ tool: "clear" });
    updateTools();
  }

  function point(e: PointerEvent) {
    const bounds = paper.getBoundingClientRect();
    return {
      x: (e.clientX - bounds.left) * paper.width / bounds.width,
      y: (e.clientY - bounds.top) * paper.height / bounds.height,
    };
  }

  paper.onpointerdown = (e) => {
    if (e.button !== 0 || pointer !== null || (clear.disabled && ink === colors.Eraser)) return;
    const start = point(e);
    if (filling()) {
      const spans = fillRegion(ctx.getImageData(0, 0, paper.width, paper.height), start);
      if (spans.length) {
        add({ tool: "fill", ink, spans });
        toggleFill(false);
      } else {
        hint.textContent = "There’s a gap! Close the outline or tap Fill to go back.";
      }
      return;
    }
    hint.hidden = true;
    pointer = e.pointerId;
    paper.setPointerCapture(pointer);
    active = { tool: "pen", ink, width: size.valueAsNumber, points: [start] };
    add(active);
  };
  paper.onpointermove = (e) => {
    if (!active || pointer !== e.pointerId) return;
    const samples = e.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [e]) {
      const next = point(sample);
      line(active, active.points.at(-1)!, next);
      active.points.push(next);
    }
  };
  paper.onlostpointercapture = (e) => {
    if (pointer === e.pointerId) {
      pointer = null;
      active = null;
    }
  };
  undo.onclick = () => {
    if (active || !actions.length) return;
    future.push(actions.pop()!);
    paint({ tool: "clear" });
    for (const action of actions) paint(action);
    updateTools();
  };
  redo.onclick = () => {
    if (active || !future.length) return;
    const action = future.pop()!;
    actions.push(action);
    paint(action);
    updateTools();
  };
  clear.onclick = () => {
    if (active) return;
    toggleFill(false);
    add({ tool: "clear" });
  };
  document.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() !== "z" || !(e.ctrlKey || e.metaKey) || !paper.getClientRects().length) return;
    if (e.target instanceof Element && e.target.closest('input, textarea, dialog')) return;
    e.preventDefault();
    (e.shiftKey ? redo : undo).click();
  });
  function finish(edit: boolean) {
    if (active) return;
    const copy = paper.cloneNode() as HTMLCanvasElement;
    copy.getContext("2d")!.drawImage(paper, 0, 0);
    submit(copy, edit, reset);
  }
  send.onclick = () => finish(false);
  style.onclick = () => finish(true);
  reset();
}
