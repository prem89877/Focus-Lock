import assert from "node:assert/strict";
import { test } from "node:test";

import { assertOwner, getVerifiedUser } from "../src/lib/security/auth.ts";
import { safeRedirectPath } from "../src/lib/security/redirect.ts";

test("safe redirect keeps same-origin paths", () => {
  assert.equal(safeRedirectPath("/dashboard?tab=1#top"), "/dashboard?tab=1#top");
});

test("safe redirect rejects anything that could leave the site", () => {
  const unsafe = ["https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/..//evil.example", "dashboard", 42, null];
  for (const target of unsafe) {
    assert.equal(safeRedirectPath(target), "/", String(target));
  }
});

type Auth = Parameters<typeof getVerifiedUser>[0];
const auth = (data: unknown, error: unknown) => ({ auth: { getUser: async () => ({ data, error }) } }) as unknown as Auth;

test("verified user is returned only without an error", async () => {
  assert.deepEqual(await getVerifiedUser(auth({ user: { id: "u1" } }, null)), { id: "u1" });
  await assert.rejects(getVerifiedUser(auth({ user: null }, null)), { code: "AUTHENTICATION_ERROR" });
  await assert.rejects(getVerifiedUser(auth({ user: null }, { status: 401 })), { code: "AUTHENTICATION_ERROR" });
  await assert.rejects(getVerifiedUser(auth({ user: null }, { status: 503 })), { code: "INTERNAL_ERROR" });
});

test("ownership check", () => {
  assert.doesNotThrow(() => assertOwner("u1", "u1"));
  assert.throws(() => assertOwner("u1", "u2"), { code: "AUTHORIZATION_ERROR" });
  assert.throws(() => assertOwner("u1", null), { code: "AUTHORIZATION_ERROR" });
});
