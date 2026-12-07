/**
 * A form submission that was refused, as `ValidationFailureRedirect`
 * sends it back to its form.
 */
export type RefusedFormSubmission = {
    /** The messages the form's page shows, by field. */
    readonly fieldErrors: Readonly<Record<string, readonly string[]>>;

    /**
     * Whether what was typed is flashed for the form's page to fill in
     * again. When false, only the messages are flashed, and the request's
     * body is not read.
     */
    readonly flashesSubmittedInput: boolean;

    /** What was refused, as a debug record's sentence begins: `A failed validation`. */
    readonly refusalDescription: string;

    /** What the request is answered with when it cannot be redirected, as a debug record names it: `a 422`. */
    readonly answerWhenNotRedirected: string;
};
