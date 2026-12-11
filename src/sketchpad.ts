type Point = { x: number; y: number };
type Stroke = { ink: string; width: number; points: Point[] };

const colors = {
  Midnight: "#202844", Red: "#ed3547", Orange: "#ff8124", Yellow: "#ffce17",
  Green: "#32b459", Blue: "#2095ee", Purple: "#874de5", Pink: "#ff64ac", Eraser: "#ffffff",
};

export function setupSketchpad(submit: (paper: HTMLCanvasElement) => void) {
  const paper = document.querySelector<HTMLCanvasElement>("#paper")!;
  const ctx = paper.getContext("2d", { alpha: false })!;
  const palette = document.getElementById("palette")!;
  const size = document.querySelector<HTMLInputElement>("#brush-size")!;
  const undo = document.querySelector<HTMLButtonElement>("#undo-stroke")!;
  const clear = document.querySelector<HTMLButtonElement>("#clear-paper")!;
  const send = document.querySelector<HTMLButtonElement>("#sketch-send")!;
  let ink = colors.Midnight;
  let pointer: number | null = null;
  let cleared: Stroke[] = [];
  const strokes: Stroke[] = [];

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
    ctx.strokeStyle = stroke.ink;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
  }

  function redraw() {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, paper.width, paper.height);
    for (const stroke of strokes) {
      stroke.points.forEach((point, i) => line(stroke, stroke.points[i - 1] ?? point, point));
    }
    undo.disabled = !strokes.length && !cleared.length;
    clear.disabled = send.disabled = !strokes.length;
  }

  function point(e: PointerEvent) {
    const bounds = paper.getBoundingClientRect();
    return {
      x: (e.clientX - bounds.left) * paper.width / bounds.width,
      y: (e.clientY - bounds.top) * paper.height / bounds.height,
    };
  }

  paper.onpointerdown = (e) => {
    if (e.button !== 0 || pointer !== null || (!strokes.length && ink === colors.Eraser)) return;
    pointer = e.pointerId;
    paper.setPointerCapture(pointer);
    const start = point(e);
    const stroke = { ink, width: size.valueAsNumber, points: [start] };
    strokes.push(stroke);
    line(stroke, start, start);
    undo.disabled = clear.disabled = send.disabled = false;
  };
  paper.onpointermove = (e) => {
    if (pointer !== e.pointerId) return;
    const stroke = strokes.at(-1)!;
    const next = point(e);
    line(stroke, stroke.points.at(-1)!, next);
    stroke.points.push(next);
  };
  paper.onlostpointercapture = (e) => {
    if (pointer === e.pointerId) pointer = null;
  };
  undo.onclick = () => {
    if (pointer !== null) return;
    if (strokes.length) strokes.pop();
    else {
      strokes.push(...cleared);
      cleared = [];
    }
    redraw();
  };
  clear.onclick = () => {
    if (pointer !== null) return;
    cleared = strokes.splice(0);
    redraw();
  };
  send.onclick = () => {
    if (pointer !== null) return;
    // Jobs retain their own image while the player starts the next drawing.
    const copy = paper.cloneNode() as HTMLCanvasElement;
    copy.getContext("2d")!.drawImage(paper, 0, 0);
    submit(copy);
    cleared = [];
    strokes.length = 0;
    redraw();
  };
  redraw();
}
