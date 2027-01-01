import assert from "node:assert/strict";
import { test } from "node:test";

import { EnvError, parsePublicEnv } from "../src/config/env.ts";

const url = "https://example.supabase.co";
const jwt = (role: string) => `x.${Buffer.from(JSON.stringify({ role })).toString("base64url")}.y`;

test("accepts a public URL and anon key", () => {
  const env = parsePublicEnv({ NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt("anon") });
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, url);
});

test("names missing variables", () => {
  assert.throws(() => parsePublicEnv({}), (error: unknown) => {
    assert.ok(error instanceof EnvError);
    assert.match(error.message, /NEXT_PUBLIC_SUPABASE_URL/);
    assert.match(error.message, /NEXT_PUBLIC_SUPABASE_ANON_KEY/);
    return true;
  });
});

test("rejects privileged keys without printing them", () => {
  for (const key of [jwt("service_role"), "sb_secret_abc123"]) {
    assert.throws(
      () => parsePublicEnv({ NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: key }),
      (error: unknown) => error instanceof EnvError && !error.message.includes(key),
    );
  }
});
