import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const SERVER_ONLY_MODULES = [
  "src/lib/supabase/server.ts",
  "src/lib/supabase/proxy.ts",
  "src/lib/supabase/admin.ts",
  "src/lib/security/session.ts",
  "src/modules/payments/razorpay.ts",
];

const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => join("src", file));

test("server modules carry the server-only guard", () => {
  for (const file of SERVER_ONLY_MODULES) {
    assert.match(readFileSync(file, "utf8"), /^import "server-only";/, file);
  }
});

test("the guard throws outside a server bundle", () => {
  assert.throws(
    () => execFileSync(process.execPath, ["--input-type=module", "-e", 'import "server-only";'], { stdio: "pipe" }),
    /cannot be imported from a Client Component/,
  );
});

test("the service-role key stays server only", () => {
  // Only the env validator reads it. The client is built only by these server routes.
  const credentialRoute = join("src", "app", "api", "devices", "[deviceId]", "credentials", "route.ts");
  for (const file of sources) {
    const code = readFileSync(file, "utf8");
    if (file !== join("src", "config", "env.ts")) {
      assert.doesNotMatch(code, /SERVICE_ROLE_KEY/, file);
    }
    assert.doesNotMatch(code, /NEXT_PUBLIC_[A-Z_]*SERVICE/, file);
    const trusted =
      file === credentialRoute ||
      file.startsWith(join("src", "app", "api", "device-sync")) ||
      file.startsWith(join("src", "app", "api", "internal")) ||
      file.startsWith(join("src", "app", "api", "payments")) ||
      file === join("src", "app", "api", "webhooks", "razorpay", "route.ts");
    if (file !== join("src", "modules", "payments", "config.ts")) {
      assert.doesNotMatch(code, /RAZORPAY_(KEY_SECRET|WEBHOOK_SECRET)/, file);
    }
    if (!trusted) {
      assert.doesNotMatch(code, /from ["'][^"']*supabase\/admin/, file);
    }
    if (/^["']use client["']/m.test(code)) {
      assert.doesNotMatch(code, /(supabase\/(server|proxy|admin)|security\/session|config\/env.*ServiceRole)/, file);
    }
  }
});
