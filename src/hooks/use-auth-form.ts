"use client";

import { useRef, useState, type FormEvent } from "react";
import type { z } from "zod";

import { fieldErrors } from "../features/auth/schemas.ts";
import { ApiError } from "../services/api-client.ts";

/** Validation, pending state, duplicate-submit lock and error mapping for one form. */
export function useAuthForm<T extends z.ZodType>(schema: T, submit: (data: z.infer<T>) => Promise<string | void>) {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    setFailure(null);
    const parsed = schema.safeParse(Object.fromEntries(new FormData(event.currentTarget)));
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    setErrors({});
    busy.current = true;
    setPending(true);
    try {
      const message = await submit(parsed.data);
      if (message) setSuccess(message);
    } catch (error) {
      if (error instanceof ApiError) setErrors(error.fields);
      setFailure(error instanceof ApiError ? error.message : "Something went wrong. Try again.");
    }
    busy.current = false;
    setPending(false);
  }

  return { onSubmit, pending, errors, failure, success };
}
