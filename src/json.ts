/**
 * Narrow readers for Stripe JSON. Empty strings are treated as missing.
 * Field names checked against https://docs.stripe.com/api on 2026-11-22.
 */

export type JsonObject = { [key: string]: unknown };

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function trimmed(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

export function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Stripe expandable fields are either an id string or an object with `id`. */
export function expandableId(value: unknown): string | null {
  return trimmed(value) ?? (isObject(value) ? trimmed(value.id) : null);
}

export function expandableObject(value: unknown): JsonObject | null {
  return isObject(value) && str(value.id) ? value : null;
}
