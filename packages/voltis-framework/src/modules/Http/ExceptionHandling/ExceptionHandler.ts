import type { Context } from "@voltis/modules/Http/Context";

export abstract class ExceptionHandler
{
    public abstract report(error: unknown, context: Context): void;
    public abstract render(error: unknown, context: Context): void;
    public abstract renderNotFound(context: Context): void;
    public abstract renderMethodNotAllowed(context: Context, allowHeader: string): void;
}
