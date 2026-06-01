import { Context } from "@voltis/modules/Http/Context";

export type TrailContext = Pick<Context, "get" | "set">;

export function createRequestContext(path: string, init: RequestInit = {}): Context
{
    // Default to an API/JSON client. The framework now negotiates error
    // responses (JSON for API/XHR callers, HTML for browsers), and these
    // backend integration tests assert the JSON error shape — so absent an
    // explicit `Accept`, they would otherwise receive an HTML error page.
    // Tests that exercise HTML negotiation pass their own `Accept` to override.
    const headers = new Headers(init.headers);

    if (!headers.has("Accept"))
    {
        headers.set("Accept", "application/json");
    }

    return Context.create(new Request(`https://voltis.test${path}`, { ...init, headers: headers }));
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
