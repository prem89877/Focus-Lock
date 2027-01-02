/** Circular theme reveal: the new theme spreads out from the tapped point (View Transitions API). */

type Click = { detail: number; clientX: number; clientY: number };
type Box = { left: number; top: number; width: number; height: number };
export type Point = { x: number; y: number };

const ATTRIBUTE = "data-theme-reveal";
const MARKER = "theme-reveal-tap";
let latest = 0;

/** Keyboard clicks carry no position, so they start at the middle of the button. */
export function revealOrigin(click: Click, button: Box): Point {
  if (click.detail > 0) return { x: click.clientX, y: click.clientY };
  return { x: button.left + button.width / 2, y: button.top + button.height / 2 };
}

/** Distance to the farthest screen corner, so the circle always covers everything. */
export function revealRadius({ x, y }: Point, width: number, height: number): number {
  return Math.ceil(Math.hypot(Math.max(x, width - x), Math.max(y, height - y)));
}

/** Index of the box under the tap, or -1. */
export function boxAt({ x, y }: Point, boxes: Box[]): number {
  return boxes.findIndex((b) => x >= b.left && x < b.left + b.width && y >= b.top && y < b.top + b.height);
}

/**
 * Phone browser bars make the snapshot's origin differ from the page's, which moves the circle off
 * the finger. An invisible marker at the tap point tells where that point is inside the snapshot.
 */
function addMarker({ x, y }: Point): HTMLElement {
  document.getElementById(MARKER)?.remove();
  const marker = document.createElement("div");
  marker.id = MARKER;
  marker.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:1px;height:1px;pointer-events:none;view-transition-name:${MARKER}`;
  document.body.append(marker);
  return marker;
}

/** Runs `update` with the reveal effect, or at once if unsupported or motion is reduced. */
export function revealTheme(origin: Point, update: () => void): void {
  if (typeof document.startViewTransition !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return;
  }
  const root = document.documentElement;
  const place = ({ x, y }: Point) => {
    root.style.setProperty("--reveal-x", `${x}px`);
    root.style.setProperty("--reveal-y", `${y}px`);
  };
  place(origin);
  // The extra 200px covers the area behind the browser bars.
  root.style.setProperty("--reveal-max", `${revealRadius(origin, innerWidth, innerHeight) + 200}px`);
  const marker = addMarker(origin);
  root.setAttribute(ATTRIBUTE, "");
  const id = ++latest;
  const done = () => {
    // A newer tap owns the attribute until its own reveal ends.
    if (id !== latest) return;
    root.removeAttribute(ATTRIBUTE);
    marker.remove();
  };
  const transition = document.startViewTransition(update);
  transition.ready.then(
    () => {
      const { transform } = getComputedStyle(root, `::view-transition-group(${MARKER})`);
      if (id !== latest || !transform || transform === "none") return;
      const at = new DOMMatrixReadOnly(transform);
      place({ x: at.m41, y: at.m42 });
    },
    () => {},
  );
  transition.finished.then(done, done);
}
