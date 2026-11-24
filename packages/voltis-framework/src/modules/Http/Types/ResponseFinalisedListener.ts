import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RequestEnding } from "@voltis/modules/Http/Session/Types/RequestEnding";

/**
 * What `context.onResponseFinalised()` registers: called once, by the
 * HTTP kernel, when it has finalised the request's response.
 *
 * `response` is the response the client is sent, with its final status
 * and headers: for a request that threw, that is the error response the
 * exception was turned into. `requestEnding` says how the request ended.
 * Whoever made an `aborted` request may never read the response.
 *
 * Write a listener as a short, synchronous function, such as one that
 * writes a log record or adds to a count kept in memory. It runs on the
 * response's path, after the response is finalised and before it is
 * sent.
 *
 * Do not write a listener as an async function. The kernel does not
 * wait for it, so the response is sent while it runs, and what it does
 * after its first `await` runs once the request's scope has ended,
 * where nothing request-scoped can be resolved, and in no set order
 * against the other listeners. Work that has to wait on something, such
 * as a call over the network, does not belong in a listener.
 *
 * The kernel still handles an async listener's rejection, logging it as
 * it does a synchronous listener's throw, because a rejection nothing
 * handles would end the server process. That is a safety net, not a
 * way to write a listener.
 *
 * The return type is `void` so that a listener may return anything, as
 * an arrow function with an expression body does. It cannot refuse an
 * async function: TypeScript accepts a function that returns a promise
 * wherever one that returns `void` is asked for.
 */
export type ResponseFinalisedListener = (response: HttpResponse, requestEnding: RequestEnding) => void;
