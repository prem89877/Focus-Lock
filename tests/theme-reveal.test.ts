import assert from "node:assert/strict";
import { test } from "node:test";

import { boxAt, revealOrigin, revealRadius } from "../src/lib/theme-reveal.ts";

const button = { left: 100, top: 20, width: 60, height: 40 };

test("reveal starts at the tapped point, or the button centre for keyboard", () => {
  assert.deepEqual(revealOrigin({ detail: 1, clientX: 110, clientY: 30 }, button), { x: 110, y: 30 });
  assert.deepEqual(revealOrigin({ detail: 0, clientX: 0, clientY: 0 }, button), { x: 130, y: 40 });
});

test("reveal radius reaches the farthest corner", () => {
  assert.equal(revealRadius({ x: 0, y: 0 }, 300, 400), 500);
  assert.equal(revealRadius({ x: 300, y: 400 }, 300, 400), 500);
});

test("a tap during the reveal finds the button under it", () => {
  assert.equal(boxAt({ x: 170, y: 30 }, [button, { ...button, left: 160 }]), 1);
  assert.equal(boxAt({ x: 10, y: 30 }, [button]), -1);
});
