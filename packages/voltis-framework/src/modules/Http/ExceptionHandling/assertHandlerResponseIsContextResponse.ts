import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";

/**
 * Validate that an exception handler's `render()` returned the exact
 * `HttpResponse` instance attached to the request's `Context` — i.e. that
 * userland mutated `context.response` rather than constructing a fresh
 * `HttpResponse`.
 *
 * The contract: every request has a single `context.response` that
 * accumulates state (status, headers, body) over the request lifecycle,
 * including framework decorators like CORS reapplication. A fresh
 * `HttpResponse` returned from a handler — even one with the right body
 * and status — would silently bypass those decorators and, in the global
 * handler path, be dropped entirely by the kernel (which uses the
 * resolution's response only as a flag to decide whether to skip the
 * framework default; the actual response value flows through
 * `context.response`).
 *
 * The success path enforces the same invariant inside `ControllerActionInvoker`
 * via a runtime guard on the controller method's return value. This helper
 * is the corresponding guard for the catch paths — per-controller and
 * global exception handlers — so userland gets a clear diagnostic instead
 * of a silent failure when the contract is violated.
 *
 * Throws a plain `Error` with a developer-facing message naming the
 * offending handler. The kernel's outer safety net catches it and falls
 * back to a generic 500 response, so a misbehaving handler degrades
 * gracefully without hanging the request.
 */
export function assertHandlerResponseIsContextResponse(
    handlerResponse: HttpResponse,
    contextResponse: HttpResponse,
    handlerLabel: string
): void
{
    if (handlerResponse === contextResponse)
    {
        return;
    }

    throw new Error(
        `${handlerLabel} returned a different HttpResponse instance than \`context.response\`. ` +
        "Every request has a single response object (`context.response`) and exception handlers must mutate it. " +
        "Constructing a fresh `HttpResponse` and returning it would silently strip framework decorators such as " +
        "CORS headers — return the result of mutating `context.response` instead " +
        "(e.g. `return context.response.json(...)`)."
    );
}
