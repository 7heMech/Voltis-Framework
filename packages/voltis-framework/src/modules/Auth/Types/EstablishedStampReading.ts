/**
 * What a session holds as the sessions-invalidated stamp it was
 * established under:
 *
 * - `absent`: it holds none. The app attached the user to the session
 *   itself, through `context.session`.
 * - `held`: it holds `stamp`.
 * - `invalid`: it holds a value that is not a stamp. Stored values come
 *   from outside the process, so such a session is ended, never read as
 *   one with no stamp.
 */
export type EstablishedStampReading =
    | { readonly state: "absent" }
    | { readonly state: "held"; readonly stamp: string }
    | { readonly state: "invalid" };
