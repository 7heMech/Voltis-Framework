import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class TooManyRequestsException extends HttpException
{
    public static override readonly displayName: string = "TooManyRequestsException";

    public readonly retryAfter: number | null;

    public constructor(retryAfter: number | null = null, message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.TOO_MANY_REQUESTS, "too_many_requests", message ?? "Too Many Requests.", options);
        this.name = "TooManyRequestsException";
        this.retryAfter = retryAfter;
    }
}
