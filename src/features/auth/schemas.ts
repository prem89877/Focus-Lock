import { z } from "zod";

// Mirrors the rules in src/modules/auth/service.ts. The server stays authoritative.
const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address").max(254));
const newPassword = z
  .string()
  .min(8, "Use at least 8 characters")
  .refine((value) => new TextEncoder().encode(value).length <= 72, "Password is too long");
const matching = (data: { password: string; confirmPassword: string }) => data.password === data.confirmPassword;
const mismatch = { path: ["confirmPassword"], message: "Passwords do not match" };

export const loginForm = z.object({ email, password: z.string().min(1, "Enter your password").max(200) });
export const signupForm = z.object({ email, password: newPassword, confirmPassword: z.string() }).refine(matching, mismatch);
export const forgotForm = z.object({ email });
export const resetForm = z.object({ password: newPassword, confirmPassword: z.string() }).refine(matching, mismatch);

export function fieldErrors(error: z.ZodError): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of error.issues) result[issue.path.join(".")] ??= issue.message;
  return result;
}
