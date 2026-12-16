import type { SessionValue } from "#voltis/modules/Session/Types/SessionValue";

/**
 * What a stored session holds under one of the framework's own keys,
 * read outside the session's request:
 *
 * - `held`: it holds `value`, decoded.
 * - `none`: the session is live and holds nothing under the key.
 * - `unreadable`: it holds a value under the key that cannot be
 *   decoded. Stored values come from outside the process, so this is an
 *   outcome, never a thrown error.
 * - `not-live`: the session has expired, was deleted, or holds a row
 *   that cannot be read, so it holds nothing a caller can use.
 */
export type StoredFrameworkValue =
    | { readonly state: "held"; readonly value: SessionValue }
    | { readonly state: "none" }
    | { readonly state: "unreadable" }
    | { readonly state: "not-live" };
