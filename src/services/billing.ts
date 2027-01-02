// Billing and profile calls. Every path is an existing backend route.
import { apiRequest } from "./api-client.ts";
import type { Quota } from "./focus.ts";

const id = encodeURIComponent;
const get = async <T>(path: string) => (await apiRequest<T>(path)).data;
const post = async <T>(path: string, body?: unknown) =>
  (await apiRequest<T>(path, { method: "POST", body, timeoutMs: 30_000 })).data;

export type PaidPlanCode = "premium_individual" | "family";
export type Price = { amountMinor: number; currency: string; periodDays: number };
export type Plan = {
  code: string;
  name: string;
  scope: string;
  isDefault: boolean;
  limits: Record<string, number | null>;
  price: Price | null;
};
export type Subscription = {
  subscriptionId: string;
  plan: string | null;
  status: string;
  entitled: boolean;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelRequestedAt: string | null;
  lastFailureAt: string | null;
};
export type ScopeSubscription = {
  plan: string | null;
  overQuota: boolean;
  usage: Quota[];
  subscriptions: Subscription[];
};
export type Order = { orderId: string; amountMinor: number; currency: string; status: string; keyId: string };
export type Payment = {
  orderId: string;
  status: string;
  amountMinor: number;
  currency: string;
  subscriptionId: string;
  periodStart: string | null;
  periodEnd: string | null;
  createdAt: string;
};
export type CheckoutProof = { orderId: string; paymentId: string; signature: string };
export type Profile = {
  id: string;
  email: string | null;
  displayName: string | null;
  timezone: string;
  createdAt: string;
  updatedAt: string;
};

export const listPlans = () => get<Plan[]>("/api/subscription-plans");
export const getPersonalSubscription = () => get<ScopeSubscription>("/api/subscription");
export const getFamilyBilling = (familyId: string) =>
  get<ScopeSubscription>(`/api/families/${id(familyId)}/subscription`);
export const cancelRenewal = (subscriptionId: string) => post<null>(`/api/subscriptions/${id(subscriptionId)}/cancel`);

export const createOrder = (body: { planCode: PaidPlanCode; familyId?: string; idempotencyKey: string }) =>
  post<Order>("/api/payments/orders", body);
export const verifyPayment = (body: CheckoutProof) => post<{ status: string }>("/api/payments/verify", body);
export const getPayment = (orderId: string) => get<Payment>(`/api/payments/${id(orderId)}`);

export const getProfile = () => get<Profile>("/api/profile");
export const updateProfile = async (body: { displayName?: string | null; timezone?: string }) =>
  (await apiRequest<Profile>("/api/profile", { method: "PATCH", body })).data;
