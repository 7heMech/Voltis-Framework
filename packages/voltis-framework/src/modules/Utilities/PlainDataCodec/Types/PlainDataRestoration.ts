/**
 * What an extension says about a tagged value on the way back: the value
 * it rebuilt, or that the tag is not one of its own.
 */
export type PlainDataRestoration =
    | { readonly outcome: "restored"; readonly value: unknown }
    | { readonly outcome: "unknown-tag" };
