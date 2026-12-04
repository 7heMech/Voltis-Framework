import type { ClientPage } from "./ClientPage";

/** What a `VoltisClient` is built with. Every option can be left out. */
export type VoltisClientOptions = {
    /**
     * Called when the server answers any request with a `401`: nobody is
     * signed in, most often because the session ended while the page was
     * open. An application shows its sign-in page from here. The call
     * that got the `401` then throws `UnauthenticatedError`, once this
     * has returned, or, when it returns a promise, once that has
     * settled. If this throws, its error is what the call rejects with.
     */
    readonly onUnauthenticated?: () => void | Promise<void>;

    /**
     * Called when the server refuses any request because the signed-in
     * user's email address is not verified: a `403` whose code is
     * `email_unverified`, which a route that needs a verified address
     * answers. An application shows the page where the address is
     * verified from here. The call that was refused then throws
     * `EmailUnverifiedError`, once this has returned, or, when it
     * returns a promise, once that has settled. If this throws, its
     * error is what the call rejects with.
     */
    readonly onEmailUnverified?: () => void | Promise<void>;

    /**
     * Where the client asks for the session's CSRF token: the path of a
     * `GET` route of the application's own, in the web group, that makes
     * the session's token and answers with no content, such as
     * `/data/csrf-token`. The token reaches the client in the answer's
     * `X-CSRF-Token` header, as it does from every route in that group.
     *
     * Before a request that sends the token, a client that holds none,
     * and finds none in the page's `csrf-token` meta tag, asks here
     * first, so the request is never refused for lacking one. When the
     * route answers outside `2xx`, the request is not sent and the call
     * throws `CsrfTokenUnavailableError`.
     *
     * Left out, a request is sent with whatever token the client holds,
     * or with none, and a refusal for its token that carries the current
     * one is sent once more with it.
     */
    readonly csrfTokenPath?: string;

    /**
     * How long a call waits for the server, in milliseconds, before it
     * rejects with `RequestTimedOutError`: from the call until its answer
     * has been read, the request for a CSRF token and a second send after
     * a refusal for the token included. `null` waits with no limit. Thirty
     * seconds when left out. A call's own `timeoutMs` takes its place.
     *
     * A whole number of milliseconds, at most the longest wait a
     * browser's timer can hold, a little under 25 days. Any other value
     * throws a `RangeError` when the client is made.
     */
    readonly timeoutMs?: number | null;

    /**
     * What requests are sent with. The browser's `fetch` when left out.
     * For code that runs the client where there is no browser, such as a
     * test.
     */
    readonly fetch?: (address: string, init: RequestInit) => Promise<Response>;

    /**
     * The page the client runs in. The browser's `window` when left out.
     * For code that runs the client where there is no browser, such as a
     * test.
     */
    readonly page?: ClientPage;
};
