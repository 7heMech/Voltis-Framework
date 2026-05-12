import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class GoneException extends HttpException
{
    public static override readonly displayName: string = "GoneException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.GONE, "gone", message ?? "Gone.", options);
        this.name = "GoneException";
    }
}
