import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class ConflictException extends HttpException
{
    public static override readonly displayName: string = "ConflictException";

    public constructor(message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.CONFLICT, "conflict", message ?? "Conflict.", options);
        this.name = "ConflictException";
    }
}
