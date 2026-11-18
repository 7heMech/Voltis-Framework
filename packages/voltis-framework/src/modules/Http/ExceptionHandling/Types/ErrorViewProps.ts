/**
 * What an error view is given: exactly what the framework's built-in
 * error page shows, and nothing more. The message is the one the
 * built-in page prints, so for a failure the client must learn nothing
 * about, a `500` say, it is the generic one and never the error's own.
 */
export type ErrorViewProps = {
    /** The response's status, from 400 to 599. */
    readonly status: number;

    /** The line the built-in page prints under the status, such as `404 Not Found`. */
    readonly message: string;

    /**
     * The validation messages of each field, for a failed validation.
     * Empty for every other error.
     */
    readonly fieldErrors: Readonly<Record<string, readonly string[]>>;
};
