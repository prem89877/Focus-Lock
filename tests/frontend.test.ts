import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { guardRedirect } from "../src/config/routes.ts";
import { callbackMessage } from "../src/features/auth/messages.ts";
import { fieldErrors, loginForm, resetForm, signupForm } from "../src/features/auth/schemas.ts";
import { safeRedirectPath } from "../src/lib/security/redirect.ts";
import { ApiError, apiRequest } from "../src/services/api-client.ts";
import { googleSignInUrl, login } from "../src/services/auth.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const reply = (body: unknown, status = 200) => {
  globalThis.fetch = async () => Response.json(body, { status });
};

test("guard protects only dashboard routes and keeps the target", () => {
  assert.equal(guardRedirect("/dashboard/a", "?x=1", false), "/login?next=%2Fdashboard%2Fa%3Fx%3D1");
  assert.equal(guardRedirect("/dashboard", "", true), null);
  assert.equal(guardRedirect("/login", "", false), null);
  assert.equal(guardRedirect("/dashboards", "", false), null);
  assert.equal(safeRedirectPath("//evil.example", "/dashboard"), "/dashboard");
});

test("forms validate fields", () => {
  const bad = signupForm.safeParse({ email: "nope", password: "short", confirmPassword: "other" });
  assert.ok(!bad.success);
  const errors = fieldErrors(bad.error);
  assert.ok(errors.email && errors.password);
  assert.equal(loginForm.safeParse({ email: " A@B.co ", password: "x" }).data?.email, "a@b.co");
  assert.equal(resetForm.safeParse({ password: "longenough", confirmPassword: "different1" }).success, false);
});

test("only known callback codes produce text", () => {
  assert.ok(callbackMessage("exchange_failed"));
  assert.equal(callbackMessage("<script>"), null);
  assert.equal(callbackMessage("toString"), null);
});

test("login returns data from the backend envelope", async () => {
  reply({ success: true, data: { userId: "u1" }, message: "Signed in" });
  assert.equal((await login({ email: "a@b.co", password: "x" })).data.userId, "u1");
  assert.equal(googleSignInUrl("/dashboard"), "/api/auth/google?next=%2Fdashboard");
});

test("backend errors and field errors are typed", async () => {
  const error = { code: "VALIDATION_ERROR", message: "Invalid request", fields: [{ field: "email", message: "bad" }] };
  reply({ success: false, error }, 400);
  await assert.rejects(apiRequest("/api/x"), (e: ApiError) => e.status === 400 && e.fields.email === "bad");
});

test("network failures and timeouts give safe messages", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("secret internal detail");
  };
  await assert.rejects(apiRequest("/api/x"), (e: ApiError) => e.code === "NETWORK" && !e.message.includes("secret"));
  globalThis.fetch = async () => {
    throw new DOMException("slow", "TimeoutError");
  };
  await assert.rejects(apiRequest("/api/x"), (e: ApiError) => e.code === "TIMEOUT");
});
