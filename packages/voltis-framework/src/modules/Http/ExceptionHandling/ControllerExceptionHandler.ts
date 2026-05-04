import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";

export abstract class ControllerExceptionHandler
{
    public abstract render(error: unknown, context: Context): Promise<HttpResponse | null>;
}
