import type { ValidationFailedError } from "../Errors/ValidationFailedError";

/**
 * What `post()`, `put()` and `patch()` hand back when the server refused
 * the input with a `422` in the framework's validation shape: `ok` is
 * `false`, and `error` holds the message and each field's messages. It
 * is handed back, not thrown, since a form that needs correcting is an
 * outcome a page shows, not a fault.
 */
export type ClientValidationFailure<InputType = Record<string, unknown>> = {
    readonly ok: false;
    readonly status: 422;
    readonly error: ValidationFailedError<InputType>;
};
