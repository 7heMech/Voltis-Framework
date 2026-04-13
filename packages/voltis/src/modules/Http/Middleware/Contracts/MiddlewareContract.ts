import type { Context } from "@voltis/modules/Http/Context";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

export interface MiddlewareContract
{
    handle(context: Context, next: MiddlewareNext): Promise<void> | void;
}
