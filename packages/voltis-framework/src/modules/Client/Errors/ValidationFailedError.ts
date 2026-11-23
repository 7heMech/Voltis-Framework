import type { FieldErrors } from "../Types/FieldErrors";
import { ClientError } from "./ClientError";

/**
 * The server refused what was sent: a `422` answer in the framework's
 * validation shape. A `post()`, `put()` or `patch()` hands it back as
 * its `error`, not thrown, since a form that needs correcting is an
 * outcome a page shows, not a fault. A `get()` or `delete()`, which
 * sends no input and hands back no failure, throws it.
 *
 * `message` is the server's message without the `422 ` the framework's
 * JSON envelope starts it with, so a page can show it as it is. `fields`
 * holds each field's messages, by field, as the server sent them. It has
 * no prototype, so reading a field that has no messages gives
 * `undefined` whatever the field is called.
 */
export class ValidationFailedError<InputType = Record<string, unknown>> extends ClientError
{
    public static override readonly displayName: string = "ValidationFailedError";

    public readonly code = "client-validation-failed" as const;

    /** The answer's status, always `422`: the client makes this error for no other. */
    public readonly status = 422 as const;

    public readonly fields: FieldErrors<InputType>;

    public constructor(message: string, fields: FieldErrors<InputType>, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "ValidationFailedError";
        this.fields = fields;
    }
}
