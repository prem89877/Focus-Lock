// Unit tests with an in-memory Supabase stand-in. RLS, quota triggers and row locking are
// enforced by the database and are covered by supabase/tests, not here.
import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { parseAppUrl, parseServiceRoleKey } from "../src/config/env.ts";
import { assertSameOrigin } from "../src/lib/api/handler.ts";
import { dbError } from "../src/lib/errors/db-error.ts";
import { rateLimit, resetRateLimits } from "../src/lib/security/rate-limit.ts";
import { generateToken, hashToken, TOKEN_PATTERN } from "../src/lib/security/tokens.ts";
import type { Db } from "../src/lib/supabase/types.ts";
import { parseBody } from "../src/lib/validation/parse.ts";
import * as auth from "../src/modules/auth/service.ts";
import * as devices from "../src/modules/devices/service.ts";
import * as families from "../src/modules/families/service.ts";
import * as profile from "../src/modules/profile/service.ts";
import { getQuota } from "../src/modules/quota/service.ts";

const APP = "https://app.example";
const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const FAMILY = "33333333-3333-4333-8333-333333333333";
const DEVICE = "44444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;
type Result = { data: unknown; error: unknown };

function fakeDb(tables: Record<string, Row[]> = {}, rpcs: Record<string, Partial<Result>> = {}) {
  const calls: { fn: string; args: unknown }[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let changes: Row | undefined;
    const run = (single: boolean): Result => {
      if (changes) rows.forEach((row) => Object.assign(row, changes));
      return { data: single ? (rows[0] ?? null) : rows, error: null };
    };
    const keep = (test: (row: Row) => boolean) => {
      rows = rows.filter(test);
      return query;
    };
    const query = {
      select: () => query,
      order: () => query,
      update: (value: Row) => {
        changes = value;
        return query;
      },
      eq: (column: string, value: unknown) => keep((row) => row[column] === value),
      is: (column: string, value: unknown) => keep((row) => (row[column] ?? null) === value),
      not: (column: string) => keep((row) => (row[column] ?? null) !== null),
      in: (column: string, values: unknown[]) => keep((row) => values.includes(row[column])),
      gt: (column: string, value: string) => keep((row) => String(row[column]) > value),
      limit: (count: number) => {
        rows = rows.slice(0, count);
        return query;
      },
      range: (start: number, end: number) => {
        rows = rows.slice(start, end + 1);
        return query;
      },
      maybeSingle: async () => run(true),
      then: (resolve: (result: Result) => unknown) => Promise.resolve(run(false)).then(resolve),
    };
    return query;
  };
  const rpc = async (fn: string, args?: unknown) => {
    calls.push({ fn, args });
    return { data: null, error: null, ...rpcs[fn] };
  };
  return { db: { from, rpc } as unknown as Db, calls };
}

const fakeAuth = (methods: Record<string, unknown>) =>
  ({ auth: methods }) as unknown as Parameters<typeof auth.logout>[0];

const membership = (role: string, userId = ME) => ({
  family_id: FAMILY,
  user_id: userId,
  role,
  status: "active",
});

const device = (overrides: Row = {}): Row => ({
  id: DEVICE,
  user_id: ME,
  platform_id: "p1",
  family_id: null,
  family_requested_id: null,
  name: "Phone",
  app_version: null,
  status: "active",
  ...overrides,
});
const platforms = [{ id: "p1", code: "android" }];

// --- shared helpers ---

test("configuration validators", () => {
  assert.equal(parseAppUrl({ APP_URL: "https://app.example/path" }), APP);
  assert.throws(() => parseAppUrl({}), { name: "EnvError" });
  assert.equal(parseServiceRoleKey({ SUPABASE_SERVICE_ROLE_KEY: "sb_secret_x" }), "sb_secret_x");
  assert.throws(() => parseServiceRoleKey({ SUPABASE_SERVICE_ROLE_KEY: "anon" }), { name: "EnvError" });
});

test("cross-origin writes are rejected", () => {
  const request = (origin?: string, method = "POST") =>
    new Request(`${APP}/api/x`, { method, headers: origin ? { origin } : {} });
  assert.doesNotThrow(() => assertSameOrigin(request(APP)));
  assert.doesNotThrow(() => assertSameOrigin(request()));
  assert.doesNotThrow(() => assertSameOrigin(request("https://evil.example", "GET")));
  for (const origin of ["https://evil.example", "null"]) {
    assert.throws(() => assertSameOrigin(request(origin)), { code: "AUTHORIZATION_ERROR" });
  }
});

test("rate limit blocks and then resets", () => {
  resetRateLimits();
  rateLimit("k", 2, 1000, 0);
  rateLimit("k", 2, 1000, 1);
  assert.throws(() => rateLimit("k", 2, 1000, 2), { code: "RATE_LIMITED" });
  assert.doesNotThrow(() => rateLimit("k", 2, 1000, 1000));
});

test("oversized body is rejected", async () => {
  const request = new Request(APP, { method: "POST", body: "x".repeat(17 * 1024) });
  await assert.rejects(parseBody(request, families.createFamilySchema), { code: "VALIDATION_ERROR" });
});

test("tokens are random and hashed", () => {
  const token = generateToken();
  assert.match(token, TOKEN_PATTERN);
  assert.notEqual(token, generateToken());
  assert.match(hashToken(token), /^\\x[0-9a-f]{64}$/);
});

test("database errors are mapped without leaking text", () => {
  const log = mock.method(console, "error", () => {});
  assert.equal(dbError({ code: "42501", message: "secret detail" }).status, 403);
  assert.equal(dbError({ code: "FL001", details: "family_members" }).message, "Plan limit reached for family members");
  assert.equal(dbError({ code: "FL001", message: "an active Family plan is required" }).status, 409);
  assert.equal(dbError({ code: "XX000", message: "private.jobs" }).message, "Something went wrong");
  log.mock.restore();
});

// --- authentication ---

const credentials = { email: "a@b.co", password: "long-enough", confirmPassword: "long-enough" };

test("registration validation", () => {
  assert.ok(auth.registerSchema.safeParse(credentials).success);
  assert.ok(!auth.registerSchema.safeParse({ ...credentials, confirmPassword: "different1" }).success);
  assert.ok(!auth.registerSchema.safeParse({ ...credentials, password: "short", confirmPassword: "short" }).success);
  assert.ok(!auth.registerSchema.safeParse({ ...credentials, role: "admin" }).success);
});

test("registration does not reveal existing accounts", async () => {
  for (const error of [null, { code: "user_already_exists", status: 422 }]) {
    const client = fakeAuth({ signUp: async () => ({ error }) });
    await assert.doesNotReject(auth.register(client, credentials, APP));
  }
});

test("login success and failures", async () => {
  const login = (result: unknown) =>
    auth.login(fakeAuth({ signInWithPassword: async () => result }), { email: "a@b.co", password: "x" });
  assert.deepEqual(await login({ data: { user: { id: ME } }, error: null }), { userId: ME });
  await assert.rejects(login({ error: { status: 400, code: "invalid_credentials" } }), {
    code: "AUTHENTICATION_ERROR",
  });
  await assert.rejects(login({ error: { status: 400, code: "email_not_confirmed" } }), {
    code: "AUTHORIZATION_ERROR",
  });
});

test("logout treats a dead session as signed out", async () => {
  await assert.doesNotReject(auth.logout(fakeAuth({ signOut: async () => ({ error: { status: 401 } }) })));
});

test("password reset answers the same for unknown addresses", async () => {
  const client = fakeAuth({ resetPasswordForEmail: async () => ({ error: { status: 400 } }) });
  await assert.doesNotReject(auth.requestPasswordReset(client, "a@b.co", APP));
});

test("password change needs a recent recovery session", async () => {
  const client = (method: string, timestamp: number) =>
    fakeAuth({
      getUser: async () => ({ data: { user: { id: ME } }, error: null }),
      getClaims: async () => ({ data: { claims: { amr: [{ method, timestamp }] } }, error: null }),
      updateUser: async () => ({ error: null }),
      signOut: async () => ({ error: null }),
    });
  const now = 1_000_000_000;
  await assert.doesNotReject(auth.updatePassword(client("recovery", now / 1000), "long-enough", now));
  await assert.rejects(auth.updatePassword(client("password", now / 1000), "long-enough", now), {
    code: "AUTHORIZATION_ERROR",
  });
  await assert.rejects(auth.updatePassword(client("recovery", now / 1000 - 3600), "long-enough", now), {
    code: "AUTHORIZATION_ERROR",
  });
});

test("OAuth callback success, failure and redirect safety", async () => {
  const client = (error: unknown) => fakeAuth({ exchangeCodeForSession: async () => ({ error }) });
  const go = (query: string, error: unknown = null) =>
    auth.handleCallback(client(error), new URLSearchParams(query), APP);
  assert.equal(await go("code=abc&next=/home"), `${APP}/home`);
  assert.equal(await go("code=abc&next=//evil.example"), `${APP}/`);
  assert.equal(await go("error=access_denied"), `${APP}/?auth_error=access_denied`);
  assert.equal(await go(""), `${APP}/?auth_error=invalid_callback`);
  assert.equal(await go("code=abc", { status: 400 }), `${APP}/?auth_error=exchange_failed`);
});

// --- profile ---

test("only approved profile fields can be changed", () => {
  assert.ok(profile.updateProfileSchema.safeParse({ displayName: "A", timezone: "Asia/Kolkata" }).success);
  for (const input of [{}, { email: "x@y.co" }, { id: OTHER }, { timezone: "Mars/Base" }]) {
    assert.ok(!profile.updateProfileSchema.safeParse(input).success, JSON.stringify(input));
  }
});

test("profile read and update stay on the caller's row", async () => {
  const rows = [
    { id: OTHER, display_name: "Other", timezone: "UTC" },
    { id: ME, display_name: "Me", timezone: "UTC" },
  ];
  const { db } = fakeDb({ profiles: rows });
  assert.equal((await profile.getProfile(db, ME)).displayName, "Me");
  await profile.updateProfile(db, ME, { displayName: "New" });
  assert.equal(rows[0]!.display_name, "Other");
  assert.equal(rows[1]!.display_name, "New");
});

test("a missing profile is repaired by the database function, not inserted", async () => {
  const { db, calls } = fakeDb();
  await assert.rejects(profile.getProfile(db, ME), { code: "NOT_FOUND" });
  assert.deepEqual(calls.map((c) => c.fn), ["ensure_my_profile"]);
});

// --- families ---

test("family creation uses the atomic database function", async () => {
  const { db, calls } = fakeDb({}, { create_family: { data: FAMILY } });
  assert.deepEqual(await families.createFamily(db, "Home"), { familyId: FAMILY });
  assert.deepEqual(calls.map((c) => c.fn), ["ensure_my_profile", "create_family"]);
});

test("non-members cannot see a family", async () => {
  const { db } = fakeDb({ family_memberships: [membership("owner", OTHER)] });
  await assert.rejects(families.getFamily(db, ME, FAMILY), { code: "NOT_FOUND" });
  await assert.rejects(families.listMembers(db, ME, FAMILY), { code: "NOT_FOUND" });
});

test("role permissions", async () => {
  const { db, calls } = fakeDb({ family_memberships: [membership("member")] });
  await assert.rejects(families.createInvitation(db, ME, FAMILY, "a@b.co"), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(families.removeMember(db, ME, FAMILY, OTHER), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(families.changeMemberRole(db, ME, FAMILY, ME, "admin"), { code: "AUTHORIZATION_ERROR" });
  const admin = fakeDb({ family_memberships: [membership("admin")] });
  await assert.rejects(families.changeMemberRole(admin.db, ME, FAMILY, OTHER, "admin"), {
    code: "AUTHORIZATION_ERROR",
  });
  assert.equal(calls.length + admin.calls.length, 0);
});

test("a client cannot choose the invited role", () => {
  assert.ok(!families.createInvitationSchema.safeParse({ email: "a@b.co", role: "admin" }).success);
});

test("invitation stores only a hash and refuses a duplicate", async () => {
  const { db, calls } = fakeDb({ family_memberships: [membership("owner")] }, {
    create_family_invitation: { data: "inv" },
  });
  const result = await families.createInvitation(db, ME, FAMILY, "a@b.co");
  const args = calls[0]!.args as Row;
  assert.equal(args.p_token_hash, hashToken(result.token));
  assert.equal(args.p_role, "member");

  const pending = fakeDb({
    family_memberships: [membership("owner")],
    family_invitations: [{ id: "i", family_id: FAMILY, invited_email: "a@b.co", expires_at: "9999-01-01" }],
  });
  await assert.rejects(families.createInvitation(pending.db, ME, FAMILY, "a@b.co"), { code: "CONFLICT" });
});

test("invitation acceptance: invalid, expired, replayed, wrong account, full family", async () => {
  const accept = (error: unknown, token = generateToken()) =>
    families.acceptInvitation(fakeDb({}, { accept_family_invitation: { data: FAMILY, error } }).db, token);
  assert.deepEqual(await accept(null), { familyId: FAMILY });
  await assert.rejects(accept(null, "bad"), { code: "VALIDATION_ERROR" });
  await assert.rejects(accept({ code: "22023" }), { code: "VALIDATION_ERROR" });
  await assert.rejects(accept({ code: "23505" }), { code: "CONFLICT" });
  await assert.rejects(accept({ code: "FL001", details: "family_members" }), { code: "CONFLICT" });
});

// --- devices ---

test("platform and ownership fields are validated", () => {
  const schema = devices.registerDeviceSchema;
  assert.ok(schema.safeParse({ platform: "ios", name: "Phone" }).success);
  assert.ok(!schema.safeParse({ platform: "linux", name: "PC" }).success);
  assert.ok(!schema.safeParse({ platform: "ios", name: "Phone", userId: OTHER }).success);
  assert.ok(!schema.safeParse({ platform: "ios", name: "Phone", familyId: FAMILY }).success);
  assert.ok(!devices.updateDeviceSchema.safeParse({ name: "x", status: "active" }).success);
});

test("personal quota violations become conflicts", async () => {
  const { db } = fakeDb({}, { register_device: { error: { code: "FL001", details: "personal_devices" } } });
  await assert.rejects(devices.registerDevice(db, { platform: "android", name: "P" }), { code: "CONFLICT" });
});

test("device list filters by scope and never exposes secrets", async () => {
  const { db } = fakeDb({
    platforms,
    devices: [
      device({ secret_hash: "x" }),
      device({ id: "fam", family_id: FAMILY }),
      device({ id: "theirs", user_id: OTHER }),
    ],
  });
  const personal = await devices.listDevices(db, ME, devices.listDevicesSchema.parse({ scope: "personal" }));
  assert.deepEqual(personal.items.map((d) => d.id), [DEVICE]);
  assert.doesNotMatch(JSON.stringify(personal), /secret|hash/);
  const family = await devices.listDevices(db, ME, devices.listDevicesSchema.parse({ scope: "family" }));
  assert.deepEqual(family.items.map((d) => d.id), ["fam"]);
});

test("another user's device cannot be renamed, revoked or credentialed", async () => {
  const { db, calls } = fakeDb({ platforms, devices: [device({ user_id: OTHER })] });
  const admin = () => assert.fail("privileged client must not be created");
  await assert.rejects(devices.renameDevice(db, ME, DEVICE, "x"), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(devices.revokeDevice(db, ME, DEVICE), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(devices.issueCredential(db, admin, ME, DEVICE), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(devices.revokeCredentials(db, admin, ME, DEVICE), { code: "AUTHORIZATION_ERROR" });
  assert.equal(calls.length, 0);
  await assert.rejects(devices.getDevice(fakeDb().db, DEVICE), { code: "NOT_FOUND" });
});

test("a plain member cannot revoke a family-managed device", async () => {
  const { db } = fakeDb({ devices: [device({ family_id: FAMILY })], family_memberships: [membership("member")] });
  await assert.rejects(devices.revokeDevice(db, ME, DEVICE), { code: "AUTHORIZATION_ERROR" });
});

test("credential rotation returns the secret once and sends only its hash", async () => {
  const user = fakeDb({ devices: [device()] });
  const admin = fakeDb({}, { issue_device_credential: { data: "cred" } });
  const result = await devices.issueCredential(user.db, () => admin.db, ME, DEVICE);
  const args = admin.calls[0]!.args as Row;
  assert.equal(args.p_secret_hash, hashToken(result.secret));
  assert.ok(!JSON.stringify(args).includes(result.secret));

  const revoked = fakeDb({ devices: [device({ status: "revoked" })] });
  await assert.rejects(devices.issueCredential(revoked.db, () => admin.db, ME, DEVICE), { code: "CONFLICT" });
});

test("family assignment is limited to the caller's device and family", async () => {
  const theirs = fakeDb({ devices: [device({ user_id: OTHER })], family_memberships: [membership("owner")] });
  await assert.rejects(devices.assignToFamily(theirs.db, ME, DEVICE, FAMILY), { code: "AUTHORIZATION_ERROR" });
  const outsider = fakeDb({ devices: [device()] });
  await assert.rejects(devices.assignToFamily(outsider.db, ME, DEVICE, FAMILY), { code: "NOT_FOUND" });
  const mine = fakeDb({ devices: [device()], family_memberships: [membership("member")] }, {
    request_device_family_assignment: { data: "pending" },
  });
  assert.deepEqual(await devices.assignToFamily(mine.db, ME, DEVICE, FAMILY), { status: "pending" });
});

test("only managers decide family requests", async () => {
  const rows = [device({ user_id: OTHER, family_requested_id: FAMILY })];
  const member = fakeDb({ devices: rows, family_memberships: [membership("member")] });
  await assert.rejects(devices.decideFamilyRequest(member.db, ME, DEVICE, true), { code: "AUTHORIZATION_ERROR" });
  const owner = fakeDb({ devices: rows, family_memberships: [membership("owner")] });
  await devices.decideFamilyRequest(owner.db, ME, DEVICE, true);
  assert.equal(owner.calls[0]!.fn, "decide_device_family_request");
});

// --- quota ---

test("over-quota state is reported and nothing is changed", async () => {
  const { db, calls } = fakeDb({}, {
    get_quota_status: {
      data: [{ resource: "personal_devices", plan_code: "free", used: 5, max_allowed: 2, over_quota: true, can_add: false }],
    },
  });
  const [status] = await getQuota(db, ME);
  assert.deepEqual(status, {
    resource: "personal_devices",
    plan: "free",
    used: 5,
    limit: 2,
    overQuota: true,
    canAdd: false,
  });
  assert.deepEqual(calls.map((c) => c.fn), ["get_quota_status"]);
});
