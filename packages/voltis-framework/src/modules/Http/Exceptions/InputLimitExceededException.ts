import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import type { HttpExceptionOptions } from "#voltis/modules/Http/Types/HttpExceptionOptions";

/**
 * Thrown when a request's input is past one of the framework's input
 * limits: a JSON body nested deeper, or holding more values, than
 * `http.jsonBody` allows, or a form body or query string past
 * `http.bracketExpansion`. It is a `MalformedInputException`, so it
 * answers the same `400 malformed_input` and a handler mapped to that
 * class claims it too.
 *
 * `limitSetting` names the setting that refused the input, such as
 * `http.jsonBody.maxValues`, and `limit` holds its value. Only a limit
 * throws this class, so the default handler, which records each one at
 * debug level with the setting and its value, never records a
 * `MalformedInputException` an application throws for reasons of its
 * own. The setting and its value stay on the server: a JSON body's
 * refusal tells the client only which limit it broke.
 */
export class InputLimitExceededException extends MalformedInputException
{
    public static override readonly displayName: string = "InputLimitExceededException";

    /** The setting that refused the input, such as `http.jsonBody.maxDepth`. */
    public readonly limitSetting: string;

    /** The setting's value when the input was refused. */
    public readonly limit: number;

    public constructor(message: string, limitSetting: string, limit: number, options?: HttpExceptionOptions)
    {
        super(message, options);
        this.name = "InputLimitExceededException";
        this.limitSetting = limitSetting;
        this.limit = limit;
    }
}
