import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { Context } from "#voltis/modules/Http/Context";

export type TrailContext = Pick<Context, "get" | "set">;

/**
 * Builds a Context for a request to a test URL as an **indifferent client** —
 * it sends no `Accept` header unless the caller supplies one. This deliberately
 * exercises the same no-`Accept` negotiation path a bare `curl` / HTTPie call
 * hits, which the content-negotiation logic specifically branches on (indifferent
 * → `wantsJson()` falls back to the XHR check; an error renders as HTML, not JSON).
 *
 * For the common API-client case — a test that asserts the JSON error shape
 * `{ code, message }` — use {@link createJsonRequestContext} instead of setting
 * the header by hand. Keeping the `Accept` signal an explicit per-test decision
 * preserves genuine coverage of the indifferent path rather than silently
 * making every test a JSON-client test.
 */
export function createRequestContext(path: string, init: RequestInit = {}): Context
{
    return testContext(new Request(`https://voltis.test${path}`, init));
}

/**
 * Builds a Context for an API/JSON client — one sending `Accept:
 * application/json`. Use this for tests that drive an error path and assert the
 * negotiated JSON body, or otherwise expect the JSON branch of content
 * negotiation. An explicit `Accept` already present in `init.headers` is
 * respected and never overridden, so a test can still force a different outcome.
 */
export function createJsonRequestContext(path: string, init: RequestInit = {}): Context
{
    const headers = new Headers(init.headers);

    if (!headers.has("Accept"))
    {
        headers.set("Accept", "application/json");
    }

    return createRequestContext(path, { ...init, headers: headers });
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
