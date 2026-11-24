/**
 * Options for a single URL-generation call.
 *
 * `absolute` (default `true`) controls whether the configured application URL
 * (`app.url`) is prefixed. Pass `absolute: false` for a path-and-query-only
 * URL — useful for `Location` headers and same-origin links. A path-only URL
 * is put under the path `app.url` holds, if any, so with `app.url` set to
 * `https://example.com/shop` it reads `/shop/users/1`.
 *
 * Either way the generated URL is guaranteed to stay on the application's own
 * origin: the path is coerced so a hostile value can never become a
 * protocol-relative (`//evil.com`) or scheme-bearing off-site URL, even under
 * `absolute: false`. Off-site redirects are an explicit, separate choice
 * (`context.redirect.away(...)`).
 */
export type UrlGenerationOptions = {
    readonly absolute?: boolean;
};
