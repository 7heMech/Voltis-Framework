import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";

/**
 * What the row reader made of a stored row: the record, or the name of
 * the first field that was outside its domain.
 */
export type SessionRowReading =
    | { readonly outcome: "read"; readonly record: SessionRecord }
    | { readonly outcome: "refused"; readonly field: string };
