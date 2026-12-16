/**
 * An object or an array `PrototypeSafeJson` has still to visit, with
 * where it sits in the document, written as `$.user.roles[0]`, which a
 * refusal names.
 */
export type SanitiseStep = {
    readonly value: object;
    readonly jsonPath: string;
};
