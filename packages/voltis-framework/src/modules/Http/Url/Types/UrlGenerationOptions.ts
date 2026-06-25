/**
 * Options for a single URL-generation call.
 *
 * `absolute` (default `true`) controls whether the configured application URL
 * (`app.url`) is prefixed. Pass `absolute: false` for a path-and-query-only
 * URL — useful for `Location` headers and same-origin links.
 */
export type UrlGenerationOptions = {
    readonly absolute?: boolean;
};
