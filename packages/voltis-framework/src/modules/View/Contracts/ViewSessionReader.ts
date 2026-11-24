/**
 * What a view's form helpers read of the session of the request being
 * answered. The View module declares it and the session that stands
 * behind it is supplied by whoever starts the render, so the View module
 * loads nothing of the session system.
 */
export interface ViewSessionReader
{
    /** The input the request before flashed. Empty when it flashed none. */
    oldInput(): Readonly<Record<string, unknown>>;

    /** The validation errors the request before flashed, by field. */
    errors(): Readonly<Record<string, readonly string[]>>;

    /** The session's CSRF token, made on the first call. */
    csrfToken(): string;
}
