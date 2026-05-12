import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class UnauthorisedException extends HttpException
{
    public static override readonly displayName: string = "UnauthorisedException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.UNAUTHORIZED, "unauthorised", message ?? "Unauthorized.", options);
        this.name = "UnauthorisedException";
    }
}
