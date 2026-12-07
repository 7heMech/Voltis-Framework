/**
 * What the client reads and writes of the page it runs in: the address
 * the page was loaded from, and the meta tag that holds the session's
 * CSRF token, which the client reads, keeps current, and adds to a page
 * that has none.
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
        querySelector(selectors: string): ClientPageElement | null;
        createElement(tagName: string): ClientPageElement;

        /** `null` in a document with no `<head>`, where the client adds no tag. */
        readonly head: { appendChild(element: object): unknown } | null;
    };
};

/** An element of the page, as far as the client reads and writes one: its attributes. */
export type ClientPageElement = {
    getAttribute(attributeName: string): string | null;
    setAttribute(attributeName: string, value: string): void;
};
