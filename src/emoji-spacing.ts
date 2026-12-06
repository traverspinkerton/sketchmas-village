/**
 * Emoji breathing room.
 *
 * Fredoka's space is only a quarter of an em wide, and colour emoji fill their
 * whole advance, so "✨ New Village" renders as "✨New Village". This wraps each
 * emoji that sits next to a space in `<span class="emo">` (styled in polish.css)
 * so it gets a little extra margin. The space itself stays in the DOM, so
 * copy/paste, screen readers and `textContent` are unchanged.
 *
 * Runs once over the page and then on every DOM change, so strings set later
 * (toasts, banners, hints, lists) are handled without touching their call sites.
 * Wrapping is idempotent: a wrapped emoji is alone in its text node and no
 * longer matches.
 */

// One emoji "cluster": a pictograph or flag, plus any variation selector,
// skin tone, keycap or ZWJ-joined pictographs that follow it.
const CLUSTER = String.raw`(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:️|⃣|[\u{1F3FB}-\u{1F3FF}])*(?:‍\p{Extended_Pictographic}(?:️|[\u{1F3FB}-\u{1F3FF}])*)*)`;
// Only emoji that touch a space, so emoji used as standalone icons are left alone.
const NEXT_TO_SPACE = new RegExp(`${CLUSTER}(?=[ \\u00A0])|(?<=[ \\u00A0])${CLUSTER}`, "gu");
const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "OPTION", "TITLE", "CANVAS"]);

function wrapTextNode(node: Text): void {
  const text = node.data;
  if (!text || text.length < 2) return;
  const parent = node.parentElement;
  if (!parent || SKIP.has(parent.tagName) || parent.classList.contains("emo") || parent.isContentEditable) return;
  if (parent.closest("svg")) return;
  NEXT_TO_SPACE.lastIndex = 0;
  if (!NEXT_TO_SPACE.test(text)) return;
  NEXT_TO_SPACE.lastIndex = 0;

  // In a flex or grid container each piece becomes its own item and the space between
  // them collapses away, so those emoji need a full word gap of margin instead.
  const display = getComputedStyle(parent).display;
  const itemized = display.includes("flex") || display.includes("grid");
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(NEXT_TO_SPACE)) {
    const at = m.index ?? 0;
    if (at > last) frag.append(text.slice(last, at));
    const span = document.createElement("span");
    const end = at + m[0].length;
    // Space after → the gap goes on the right; otherwise the emoji trails a word.
    span.className = `emo${/[ \u00A0]/.test(text[end] ?? "") ? "" : " emo-after"}${itemized ? " emo-item" : ""}`;
    span.textContent = m[0];
    frag.append(span);
    last = end;
  }
  if (last < text.length) frag.append(text.slice(last));
  node.replaceWith(frag);
}

function wrapWithin(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    wrapTextNode(root as Text);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  texts.forEach(wrapTextNode);
}

export function installEmojiSpacing(root: HTMLElement = document.body): void {
  wrapWithin(root);
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "characterData") wrapTextNode(r.target as Text);
      else r.addedNodes.forEach(wrapWithin);
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
}
