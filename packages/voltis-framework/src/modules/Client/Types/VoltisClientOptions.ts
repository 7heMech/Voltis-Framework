import type { ClientPage } from "./ClientPage";

/**
 * What a `VoltisClient` can be given in place of the browser's own. A
 * page's code passes neither; they are for code that runs the client
 * where there is no browser, such as a test.
 */
export type VoltisClientOptions = {
    /** What requests are sent with. The browser's `fetch` when left out. */
    readonly fetch?: (address: string, init: RequestInit) => Promise<Response>;

    /** The page the client runs in. The browser's `window` when left out. */
    readonly page?: ClientPage;
};
