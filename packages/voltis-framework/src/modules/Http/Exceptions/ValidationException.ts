import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export class ValidationException extends HttpException
{
    public readonly errors: Readonly<Record<string, string[]>>;

    public constructor(errors: Record<string, string[]>, message?: string, options?: { cause?: unknown })
    {
        super(HttpStatus.UNPROCESSABLE_ENTITY, "validation_failed", message ?? "The given data was invalid.", options);
        this.name = "ValidationException";
        this.errors = errors;
    }
}
