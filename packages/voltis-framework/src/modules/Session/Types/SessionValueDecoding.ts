import type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";

/**
 * What became of a stored value on its way back: the value, frozen, or
 * the reason it could not be read. A stored value comes from outside the
 * process, so one that cannot be read is an outcome, never a thrown error.
 */
export type SessionValueDecoding =
    | { readonly outcome: "decoded"; readonly value: SessionValue }
    | { readonly outcome: "undecodable"; readonly reason: string };
