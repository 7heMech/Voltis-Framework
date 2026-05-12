import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class ForbiddenException extends HttpException
{
    public static override readonly displayName: string = "ForbiddenException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.FORBIDDEN, "forbidden", message ?? "Forbidden.", options);
        this.name = "ForbiddenException";
    }
}
