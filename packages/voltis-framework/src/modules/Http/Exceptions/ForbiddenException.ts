import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class ForbiddenException extends HttpException
{
    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.FORBIDDEN, message ?? "Forbidden.", options);
        this.name = "ForbiddenException";
    }
}
