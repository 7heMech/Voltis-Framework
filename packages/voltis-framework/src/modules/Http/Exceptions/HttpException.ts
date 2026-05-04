import type { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class HttpException extends Error
{
    public readonly statusCode: HttpStatus;

    public constructor(statusCode: HttpStatus, message?: string, options?: { cause?: unknown })
    {
        super(message ?? "An HTTP error occurred.");
        this.name = "HttpException";
        this.statusCode = statusCode;

        if (options?.cause !== undefined)
        {
            this.cause = options.cause;
        }
    }
}
