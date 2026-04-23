import { Context } from "@voltis/modules/Http/Context";

export type TrailContext = Pick<Context, "get" | "set">;

export function createRequestContext(path: string, init: RequestInit = {}): Context
{
    return Context.create(new Request(`https://voltis.test${path}`, init));
}

export function appendTrail(context: TrailContext, label: string): void
{
    const trail = context.get<string[]>("trail") ?? [];
    trail.push(label);
    context.set("trail", trail);
}

export function readTrail(context: TrailContext): string[]
{
    return context.get<string[]>("trail") ?? [];
}
