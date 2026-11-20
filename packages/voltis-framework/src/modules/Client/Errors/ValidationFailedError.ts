import type { FieldErrors } from "../Types/FieldErrors";
import { ClientError } from "./ClientError";

/**
 * What the `Result` of a `post()`, `put()` or `patch()` holds when the
 * server refused what was sent: a `422` answer in the framework's
 * validation shape. It is handed back, not thrown, since a form that
 * needs correcting is an outcome a page shows, not a fault.
 *
 * `fields` holds each field's messages, by field, as the server sent
 * them. It has no prototype, so reading a field that has no messages
 * gives `undefined` whatever the field is called.
 */
export class ValidationFailedError<InputType = Record<string, unknown>> extends ClientError
{
    public static override readonly displayName: string = "ValidationFailedError";

    public readonly code = "client-validation-failed" as const;
    public readonly fields: FieldErrors<InputType>;

    public constructor(message: string, fields: FieldErrors<InputType>, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = "ValidationFailedError";
        this.fields = fields;
    }
}
