import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class NotFoundException extends HttpException
{
    public static override readonly displayName: string = "NotFoundException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.NOT_FOUND, "not_found", message ?? "Not Found.", options);
        this.name = "NotFoundException";
    }
}
