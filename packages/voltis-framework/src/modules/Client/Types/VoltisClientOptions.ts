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
