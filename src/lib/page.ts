import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { isUuid } from "@/db/tenant";
import { resolveSession } from "@/modules/auth/context";
import { configurationProblems } from "./env";
import { AppError } from "./errors";
import { newRequestId } from "./http";

/** Session for a Server Component render. Authorization still happens inside each service call. */
export const pageSession = cache(async () => {
  // An unconfigured deployment cannot authenticate anyone: send visitors to sign-in, which explains what is missing.
  if (configurationProblems().length) redirect("/login");
  try {
    const h = new Headers(await headers());
    const session = await resolveSession(h, newRequestId());
    if (session.mfa.blocked && !(h.get("x-pathname") ?? "").startsWith("/app/settings/security")) redirect("/app/settings/security");
    return session;
  } catch (error) {
    if (error instanceof AppError && (error.code === "UNAUTHENTICATED" || error.code === "FORBIDDEN")) redirect("/login");
    throw error;
  }
});

/** Maps expected service errors to the matching page state. */
export async function load<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof AppError && error.code === "NOT_FOUND") notFound();
    if (error instanceof AppError && error.code === "FORBIDDEN") redirect("/app/forbidden");
    throw error;
  }
}

export function requireId(id: string): string {
  if (!isUuid(id)) notFound();
  return id;
}

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;
export async function flatParams(searchParams: SearchParams): Promise<Record<string, string>> {
  return Object.fromEntries(Object.entries(await searchParams).flatMap(([k, v]) => (typeof v === "string" && v !== "" ? [[k, v]] : [])));
}
