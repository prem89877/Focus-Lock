import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { z } from "zod";

import { fail, ok } from "../src/lib/api/response.ts";
import { AppError } from "../src/lib/errors/app-error.ts";
import { parseBody, parseQuery } from "../src/lib/validation/parse.ts";

test("success envelope", async () => {
  const response = ok({ id: 1 }, "done", 201);
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { success: true, data: { id: 1 }, message: "done" });
});

test("known errors keep their code and status", async () => {
  const response = fail(new AppError("CONFLICT", "Already exists"));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    success: false,
    error: { code: "CONFLICT", message: "Already exists" },
  });
});

test("unknown errors leak nothing", async () => {
  const log = mock.method(console, "error", () => {});
  const response = fail(new Error("password=hunter2 relation private.jobs"));
  const body = await response.text();
  assert.equal(response.status, 500);
  assert.doesNotMatch(body, /hunter2|private\.jobs|stack/);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((c) => c.arguments)), /hunter2/);
  log.mock.restore();
});

test("body validation", async () => {
  const schema = z.object({ name: z.string() });
  const request = (body: string) => new Request("http://test", { method: "POST", body });
  assert.deepEqual(await parseBody(request('{"name":"a"}'), schema), { name: "a" });
  await assert.rejects(parseBody(request("{"), schema), { code: "VALIDATION_ERROR" });
  await assert.rejects(parseBody(request('{"name":1}'), schema), { code: "VALIDATION_ERROR" });
});

test("query validation rejects repeated keys for string fields", () => {
  const schema = z.object({ q: z.string() });
  assert.deepEqual(parseQuery(new Request("http://test?q=a"), schema), { q: "a" });
  assert.throws(() => parseQuery(new Request("http://test?q=a&q=b"), schema), { code: "VALIDATION_ERROR" });
});
