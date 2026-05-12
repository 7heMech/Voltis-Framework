import type { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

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

    public constructor(statusCode: HttpStatus, code: string, message?: string, options?: { cause?: unknown })
    {
        super(message ?? "An HTTP error occurred.");
        this.name = "HttpException";
        this.statusCode = statusCode;
        this.code = code;

        if (options?.cause !== undefined)
        {
            this.cause = options.cause;
        }
    }
}
