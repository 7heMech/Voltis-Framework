/**
 * Options for a repository's `findOrFail()` and a repository query's
 * `firstOrFail()`.
 */
export type FindOrFailOptions = {
    /**
     * Builds the error to throw when nothing matched, in place of the
     * repository's `notFoundError()` — or, on a query, of
     * `EntityNotFoundError`.
     */
    readonly notFound?: () => Error;
};
