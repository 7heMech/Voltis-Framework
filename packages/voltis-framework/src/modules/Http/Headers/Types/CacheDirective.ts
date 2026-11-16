/**
 * One directive of a `Cache-Control` value, as it was written.
 */
export type CacheDirective = {
    /** The directive's name in lower case, such as `max-age`. */
    readonly name: string;

    /**
     * What follows the `=`, quotes included, such as `60` or `"set-cookie"`.
     * `null` for a directive written without one, such as `public`.
     */
    readonly argument: string | null;
};
