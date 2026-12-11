import type { CacheControlDirectives } from "#voltis/modules/Http/Headers/CacheControlDirectives";

/**
 * What became of reading a `Cache-Control` value:
 *
 * - `parsed`: every directive in it was read.
 * - `unreadable`: it does not follow the header's grammar, so nothing in
 *   it can be relied on.
 */
export type CacheControlParsing =
    | { readonly outcome: "parsed"; readonly directives: CacheControlDirectives }
    | { readonly outcome: "unreadable" };
