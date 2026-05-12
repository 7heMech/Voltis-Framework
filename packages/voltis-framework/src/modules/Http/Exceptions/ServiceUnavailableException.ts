import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class ServiceUnavailableException extends HttpException
{
    public static override readonly displayName: string = "ServiceUnavailableException";

    public readonly retryAfter: number | null;

    public constructor(retryAfter: number | null = null, message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.SERVICE_UNAVAILABLE, "service_unavailable", message ?? "Service Unavailable.", options);
        this.name = "ServiceUnavailableException";
        this.retryAfter = retryAfter;
    }
}
