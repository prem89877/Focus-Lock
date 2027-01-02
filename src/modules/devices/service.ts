import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap } from "../../lib/errors/db-error.ts";
import { generateToken, hashToken } from "../../lib/security/tokens.ts";
import type { Db } from "../../lib/supabase/types.ts";
import { uuid } from "../../lib/validation/parse.ts";
import { findRole, MANAGERS, requireRole } from "../families/service.ts";

/** Codes seeded by migration 0005. */
export const PLATFORM_CODES = ["android", "ios", "windows", "macos", "chrome", "edge", "firefox"] as const;

const name = z.string().trim().min(1).max(100);

export const registerDeviceSchema = z.strictObject({
  platform: z.enum(PLATFORM_CODES),
  name,
  appVersion: z.string().trim().min(1).max(50).optional(),
});
// Only `name` is granted for update by the database.
export const updateDeviceSchema = z.strictObject({ name });
export const listDevicesSchema = z
  .strictObject({
    scope: z.enum(["personal", "family"]).optional(),
    familyId: uuid.optional(),
    platform: z.enum(PLATFORM_CODES).optional(),
    status: z.enum(["active", "revoked"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).max(10_000).default(0),
  })
  .refine((q) => !(q.scope === "personal" && q.familyId), {
    path: ["familyId"],
    message: "Not allowed with personal scope",
  });
export const assignFamilySchema = z.strictObject({ familyId: uuid });
export const decideRequestSchema = z.strictObject({ approve: z.boolean() });

const COLUMNS =
  "id, user_id, platform_id, family_id, family_requested_id, name, app_version, status, last_seen_at, revoked_at, created_at, updated_at";

type Row = {
  id: string;
  user_id: string;
  platform_id: string;
  family_id: string | null;
  family_requested_id: string | null;
  name: string;
  app_version: string | null;
  status: string;
  last_seen_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

async function platformRows(db: Db) {
  return unwrap(await db.from("platforms").select("id, code")) ?? [];
}

const toDevice = (row: Row, platforms: Map<string, string>) => ({
  id: row.id,
  userId: row.user_id,
  platform: platforms.get(row.platform_id) ?? null,
  scope: row.family_id ? ("family" as const) : ("personal" as const),
  familyId: row.family_id,
  familyRequestedId: row.family_requested_id,
  name: row.name,
  appVersion: row.app_version,
  status: row.status,
  lastSeenAt: row.last_seen_at,
  revokedAt: row.revoked_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** RLS hides devices the caller may not see, so they are reported as not found. */
async function loadDevice(db: Db, deviceId: string): Promise<Row> {
  const row = unwrap(await db.from("devices").select(COLUMNS).eq("id", deviceId).maybeSingle());
  if (!row) throw new AppError("NOT_FOUND", "Device not found");
  return row;
}

const forbidden = () => new AppError("AUTHORIZATION_ERROR", "You are not allowed to manage this device");

const isManager = async (db: Db, userId: string, familyId: string) => {
  const role = await findRole(db, userId, familyId);
  return role !== null && MANAGERS.includes(role);
};

/** Same rule as revoke_device(): personal device = its user, family device = owner/admin. */
async function assertCanManage(db: Db, userId: string, device: Row): Promise<void> {
  const allowed = device.family_id
    ? await isManager(db, userId, device.family_id)
    : device.user_id === userId;
  if (!allowed) throw forbidden();
}

function assertActive(device: Row): void {
  if (device.status !== "active") throw new AppError("CONFLICT", "The device is revoked");
}

/** Registers a personal device. The database trigger enforces the personal quota atomically. */
export async function registerDevice(db: Db, input: z.infer<typeof registerDeviceSchema>) {
  const deviceId = unwrap(
    await db.rpc("register_device", {
      p_platform_code: input.platform,
      p_name: input.name,
      p_app_version: input.appVersion,
    }),
    { "22023": ["VALIDATION_ERROR", "Unsupported platform"] },
  );
  return { deviceId };
}

export async function listDevices(db: Db, userId: string, q: z.infer<typeof listDevicesSchema>) {
  const platforms = await platformRows(db);
  let query = db.from("devices").select(COLUMNS);
  if (q.scope === "personal") query = query.eq("user_id", userId).is("family_id", null);
  if (q.scope === "family") query = query.not("family_id", "is", null);
  if (q.familyId) {
    const role = await requireRole(db, userId, q.familyId);
    query = query.eq("family_id", q.familyId);
    if (!MANAGERS.includes(role)) query = query.eq("user_id", userId);
  }
  if (q.platform) query = query.eq("platform_id", platforms.find((p) => p.code === q.platform)?.id ?? "");
  if (q.status) query = query.eq("status", q.status);

  // One extra row tells whether another page exists.
  const rows =
    unwrap(
      await query
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(q.offset, q.offset + q.limit),
    ) ?? [];
  const codes = new Map(platforms.map((p) => [p.id, p.code]));
  return {
    items: rows.slice(0, q.limit).map((row) => toDevice(row, codes)),
    limit: q.limit,
    offset: q.offset,
    hasMore: rows.length > q.limit,
  };
}

export async function getDevice(db: Db, deviceId: string) {
  const row = await loadDevice(db, deviceId);
  const platforms = await platformRows(db);
  return toDevice(row, new Map(platforms.map((p) => [p.id, p.code])));
}

/** Mirrors the devices_update_name policy: the device's user or a family owner/admin. */
export async function renameDevice(db: Db, userId: string, deviceId: string, newName: string) {
  const device = await loadDevice(db, deviceId);
  if (device.user_id !== userId && !(device.family_id && (await isManager(db, userId, device.family_id)))) {
    throw forbidden();
  }
  assertActive(device);
  const row = unwrap(await db.from("devices").update({ name: newName }).eq("id", deviceId).select("id").maybeSingle());
  if (!row) throw new AppError("NOT_FOUND", "Device not found");
  return getDevice(db, deviceId);
}

/** Soft revocation. A database trigger revokes every credential of the device. */
export async function revokeDevice(db: Db, userId: string, deviceId: string) {
  await assertCanManage(db, userId, await loadDevice(db, deviceId));
  unwrap(await db.rpc("revoke_device", { p_device_id: deviceId }));
}

/** Only the device's user can offer it to a family. Owner/admin are assigned at once. */
export async function assignToFamily(db: Db, userId: string, deviceId: string, familyId: string) {
  const device = await loadDevice(db, deviceId);
  if (device.user_id !== userId) throw forbidden();
  assertActive(device);
  if (device.family_id) throw new AppError("CONFLICT", "The device already belongs to a family");
  await requireRole(db, userId, familyId);
  const status = unwrap(
    await db.rpc("request_device_family_assignment", { p_device_id: deviceId, p_family_id: familyId }),
  );
  return { status };
}

export async function decideFamilyRequest(db: Db, userId: string, deviceId: string, approve: boolean) {
  const device = await loadDevice(db, deviceId);
  if (!device.family_requested_id) throw new AppError("CONFLICT", "No pending family request");
  await requireRole(db, userId, device.family_requested_id, MANAGERS);
  unwrap(await db.rpc("decide_device_family_request", { p_device_id: deviceId, p_approve: approve }), {
    "22023": ["CONFLICT", "The request is no longer pending"],
  });
}

/** Cancels the caller's pending request, or (owner/admin) returns a family device to personal scope. */
export async function removeFamilyAssignment(db: Db, userId: string, deviceId: string) {
  const device = await loadDevice(db, deviceId);
  if (device.family_id) {
    await requireRole(db, userId, device.family_id, MANAGERS);
    unwrap(await db.rpc("unassign_family_device", { p_device_id: deviceId }));
    return;
  }
  if (!device.family_requested_id) throw new AppError("CONFLICT", "The device has no family assignment");
  if (device.user_id !== userId) throw forbidden();
  unwrap(await db.rpc("cancel_device_family_request", { p_device_id: deviceId }));
}

/**
 * Issues or rotates a credential. The privileged client is created only after authorization.
 * The database keeps older credentials valid for a 5 minute overlap.
 */
export async function issueCredential(db: Db, admin: () => Db, userId: string, deviceId: string) {
  const device = await loadDevice(db, deviceId);
  await assertCanManage(db, userId, device);
  assertActive(device);
  const secret = generateToken();
  const credentialId = unwrap(
    await admin().rpc("issue_device_credential", { p_device_id: deviceId, p_secret_hash: hashToken(secret) }),
    { "22023": ["CONFLICT", "The device is not active"] },
  );
  // Returned once; only the hash is stored.
  return { credentialId, secret };
}

/** Immediate revocation of all credentials, with no overlap. */
export async function revokeCredentials(db: Db, admin: () => Db, userId: string, deviceId: string) {
  await assertCanManage(db, userId, await loadDevice(db, deviceId));
  const revoked = unwrap(
    await admin().rpc("revoke_device_credentials", { p_device_id: deviceId, p_reason: "user_request" }),
  );
  return { revoked };
}
