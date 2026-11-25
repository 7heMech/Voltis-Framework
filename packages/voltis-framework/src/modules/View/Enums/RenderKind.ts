/**
 * What a render is for, which decides the views it may hold:
 *
 * - `Page`: HTML a browser shows, written with `View`. Its views may read
 *   the request, the session and the front-end build.
 * - `Mail`: the HTML body of an email, written with the Mail module's
 *   `MailView`. It has no request, and every link in it is a full URL.
 *
 * The render's context states its kind, and each view states its own. A
 * view of one kind met in a render of the other is refused, since its
 * helpers read what only its own kind of render supplies.
 */
export const RenderKind = {
    Page: "page",
    Mail: "mail",
} as const;

export type RenderKind = typeof RenderKind[keyof typeof RenderKind];
