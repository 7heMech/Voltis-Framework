import type { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class HttpException extends Error
{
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
