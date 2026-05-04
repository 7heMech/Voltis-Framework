import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class TooManyRequestsException extends HttpException
{
    public readonly retryAfter: number | null;

    public constructor(retryAfter: number | null = null, message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.TOO_MANY_REQUESTS, message ?? "Too Many Requests.", options);
        this.name = "TooManyRequestsException";
        this.retryAfter = retryAfter;
    }
}
