/** Circular theme reveal: the new theme spreads out from the tapped point (View Transitions API). */

type Click = { detail: number; clientX: number; clientY: number };
type Box = { left: number; top: number; width: number; height: number };
export type Point = { x: number; y: number };

const ATTRIBUTE = "data-theme-reveal";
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

/** Runs `update` with the reveal effect, or at once if unsupported or motion is reduced. */
export function revealTheme(origin: Point, update: () => void): void {
  if (typeof document.startViewTransition !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    update();
    return;
  }
  const root = document.documentElement;
  root.style.setProperty("--reveal-x", `${origin.x}px`);
  root.style.setProperty("--reveal-y", `${origin.y}px`);
  root.style.setProperty("--reveal-max", `${revealRadius(origin, innerWidth, innerHeight)}px`);
  root.setAttribute(ATTRIBUTE, "");
  const id = ++latest;
  const done = () => {
    // A newer tap owns the attribute until its own reveal ends.
    if (id === latest) root.removeAttribute(ATTRIBUTE);
  };
  const transition = document.startViewTransition(update);
  transition.ready.catch(() => {});
  transition.finished.then(done, done);
}
