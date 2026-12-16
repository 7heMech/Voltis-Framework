/**
 * What makes a string one the database cannot store as written, which
 * `DatabaseValueDomain` refuses at every bind: a lone surrogate, half
 * of a UTF-16 pair, which has no UTF-8 form, or a NUL character
 * (U+0000), which PostgreSQL stores in no text or JSON document.
 */
export const UnstorableText = {
    LoneSurrogate: "lone-surrogate",
    NulCharacter: "nul-character",
} as const;

export type UnstorableText = typeof UnstorableText[keyof typeof UnstorableText];
