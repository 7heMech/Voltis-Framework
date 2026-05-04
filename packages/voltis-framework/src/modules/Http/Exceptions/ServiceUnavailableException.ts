import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class ServiceUnavailableException extends HttpException
{
    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.SERVICE_UNAVAILABLE, message ?? "Service Unavailable.", options);
        this.name = "ServiceUnavailableException";
    }
}
