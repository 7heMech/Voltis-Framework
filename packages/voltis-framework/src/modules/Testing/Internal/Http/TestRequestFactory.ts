import { Context } from "@voltis/modules/Http/Context";
import type { ContextOptions } from "@voltis/modules/Http/Context";
import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { RequestConnectionOptions } from "@voltis/modules/Http/HttpRequest";
import { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";

/**
 * Test factories for {@link HttpRequest} / {@link Context}.
 *
 * The framework requires a {@link BracketKeyExpander} on every request — input expansion is core
 * request handling, wired by the server in production (`SystemKernel` → `ServerManager` →
 * `HttpServer` → `Context.create`). These factories supply an engine-default expander so tests
 * honour that required contract without re-stating it at every construction site. Pass
 * `inputExpander` in `options` to exercise custom limits.
 */
export const defaultTestExpander: BracketKeyExpander = new BracketKeyExpander();

export function testRequest(
    bunRequest: Request,
    options: Partial<RequestConnectionOptions> = {}
): HttpRequest
{
    return HttpRequest.fromBunRequest(bunRequest, {
        ...options,
        inputExpander: options.inputExpander ?? defaultTestExpander,
    });
}

export function testContext(
    bunRequest: Request,
    options: Partial<ContextOptions> = {}
): Context
{
    return Context.create(bunRequest, {
        ...options,
        inputExpander: options.inputExpander ?? defaultTestExpander,
    });
}
