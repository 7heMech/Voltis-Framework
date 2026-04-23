import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";

export class CorsMiddleware extends Middleware
{
    private readonly corsRequestProcessor: CorsRequestProcessor;

    public constructor(corsRequestProcessor: CorsRequestProcessor)
    {
        super();
        this.corsRequestProcessor = corsRequestProcessor;
    }

    public async handle(context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return await this.corsRequestProcessor.handle(context, next);
    }
}
