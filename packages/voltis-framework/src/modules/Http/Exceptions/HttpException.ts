import type { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { HttpExceptionOptions } from "@voltis/modules/Http/Types/HttpExceptionOptions";

export class HttpException extends Error
{
    /**
     * Minification-safe display name. Read by
     * `readConstructorName(...)` for diagnostic messages
     * (duplicate-mapping errors, log entries, exception-handler
     * dispatch traces). Without this, a minified production
     * bundle would surface the mangled single-letter class name
     * in error output. Subclasses each declare their own — the
     * subclass declaration shadows this one so `readConstructorName`
     * always picks the concrete class's readable identifier.
     */
    public static readonly displayName: string = "HttpException";

    public readonly statusCode: HttpStatus;
    public readonly code: string;

    /**
     * What the client is told: the body's message, and an error page's
     * text. It is the message unless the exception was given a shorter
     * one, as an exception whose message describes how the server is
     * set up is: the message is then the server's own, for its log and
     * its handlers, and never reaches the client.
     */
    public readonly clientMessage: string;

    public constructor(statusCode: HttpStatus, code: string, message?: string, options?: HttpExceptionOptions)
    {
        super(message ?? "An HTTP error occurred.");
        this.name = "HttpException";
        this.statusCode = statusCode;
        this.code = code;
        this.clientMessage = options?.clientMessage ?? this.message;

        if (options?.cause !== undefined)
        {
            this.cause = options.cause;
        }
    }
}
