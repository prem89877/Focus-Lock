import assert from "node:assert/strict";
import { test } from "node:test";

import { GET } from "../src/app/api/health/route.ts";

test("health reports liveness and nothing else", async () => {
  const response = GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    success: true,
    data: { status: "ok" },
    message: "Service is running",
  });
});
