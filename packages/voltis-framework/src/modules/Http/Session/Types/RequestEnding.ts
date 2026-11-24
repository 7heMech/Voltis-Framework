/**
 * How a request ended, as the session's finalisation and a listener
 * registered with `context.onResponseFinalised()` are told it:
 *
 * - `completed`: the request ran to a response of its own.
 * - `failed`: something threw, and the response is an error one.
 * - `aborted`: the client disconnected or the server is draining, so
 *   whoever made the request may never read the response.
 */
export type RequestEnding = "completed" | "failed" | "aborted";
