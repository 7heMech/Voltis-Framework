import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

export abstract class Middleware implements MiddlewareContract
{
    public abstract handle(
        context: Context,
        next: MiddlewareNext
    ): HttpResponse | Promise<HttpResponse>;
}
