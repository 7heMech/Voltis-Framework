/**
 * What a session holds as the sessions-invalidated count it was
 * established under:
 *
 * - `absent`: it holds none. The app attached the user to the session
 *   itself, through `context.session`.
 * - `held`: it holds `count`.
 * - `invalid`: it holds a value that is not a count. Stored values come
 *   from outside the process, so such a session is ended, never read as
 *   one with no count.
 */
export type EstablishedCountReading =
    | { readonly state: "absent" }
    | { readonly state: "held"; readonly count: number }
    | { readonly state: "invalid" };
