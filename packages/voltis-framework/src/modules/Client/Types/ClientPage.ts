/**
 * What the client reads of the page it runs in: the address the page
 * was loaded from, and the meta tag that holds the session's CSRF
 * token.
 *
 * It is written out as the few members the client uses, and not as the
 * browser's own `Window` type, because the client is type-checked twice:
 * with an application's front end, where the browser's types exist, and
 * with the framework, where they do not. A browser's `window` fits it.
 */
export type ClientPage = {
    readonly location: {
        readonly origin: string;
    };
    readonly document: {
        querySelector(selectors: string): { getAttribute(attributeName: string): string | null } | null;
    };
};
