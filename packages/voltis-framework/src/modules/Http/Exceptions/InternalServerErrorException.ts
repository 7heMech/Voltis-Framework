import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class InternalServerErrorException extends HttpException
{
    public static override readonly displayName: string = "InternalServerErrorException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.INTERNAL_SERVER_ERROR, "internal_server_error", message ?? "Internal Server Error.", options);
        this.name = "InternalServerErrorException";
    }
}
