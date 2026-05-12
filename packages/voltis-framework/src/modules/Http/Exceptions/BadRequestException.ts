import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class BadRequestException extends HttpException
{
    public static override readonly displayName: string = "BadRequestException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.BAD_REQUEST, "bad_request", message ?? "Bad Request.", options);
        this.name = "BadRequestException";
    }
}
