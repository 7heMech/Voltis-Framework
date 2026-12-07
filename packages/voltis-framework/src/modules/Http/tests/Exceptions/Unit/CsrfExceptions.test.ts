import { describe, expect, test } from "bun:test";

import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { CsrfOriginException } from "@voltis/modules/Http/Exceptions/CsrfOriginException";
import { CsrfTokenMismatchException } from "@voltis/modules/Http/Exceptions/CsrfTokenMismatchException";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import type { CsrfComparedOrigins } from "@voltis/modules/Http/Types/CsrfComparedOrigins";

/**
 * The two exceptions the CSRF check refuses a request with. Each keeps a
 * message for the server, which says what was wrong and how the check
 * works, and a client message, which names only the error, so the
 * default handler can answer the client without telling it how the
 * server is set up. These cases pin each exception's status, code and
 * names, the server message for each of the four ways a token is
 * refused (a token sent or not, from the application's own page or
 * not), each by a phrase only that way writes, and that no client message
 * holds any of the server's detail.
 */

const COMPARED_ORIGINS: CsrfComparedOrigins = {
    secFetchSite: "cross-site",
    originHeader: "http://evil.test",
    applicationOrigin: "http://app.test",
};

/** What a client message may not say: each names how the check works, or where the token travels. */
const SERVER_DETAIL_PHRASES: readonly string[] = [
    "X-CSRF-Token",
    "_token",
    "JSON",
    "header",
    "session",
    "signs in",
    "origin",
    "subdomain",
    "port",
    "scheme",
];

function tokenRefusal(isFromOwnPage: boolean, hasSubmittedToken: boolean): CsrfTokenMismatchException
{
    return new CsrfTokenMismatchException({ isFromOwnPage: isFromOwnPage, hasSubmittedToken: hasSubmittedToken, comparedOrigins: COMPARED_ORIGINS });
}

describe("CsrfOriginException — a request sent by a page of another origin", () =>
{
    test("is a 403 HttpException with the code csrf_cross_site_request", () =>
    {
        const exception = new CsrfOriginException(COMPARED_ORIGINS);

        expect(exception).toBeInstanceOf(HttpException);
        expect(exception.statusCode).toBe(HttpStatus.FORBIDDEN);
        expect(exception.code).toBe("csrf_cross_site_request");
    });

    test("names itself in a way a minified build keeps", () =>
    {
        const exception = new CsrfOriginException(COMPARED_ORIGINS);

        expect(exception.name).toBe("CsrfOriginException");
        expect(CsrfOriginException.displayName).toBe("CsrfOriginException");
        expect(readConstructorName(CsrfOriginException)).toBe("CsrfOriginException");
    });

    test("its server message says what counts as another origin", () =>
    {
        const message = new CsrfOriginException(COMPARED_ORIGINS).message;

        expect(message).toContain("accepted only from one of this application's own pages");
        expect(message).toContain("A subdomain, another port and another scheme are each another origin.");
    });

    test("its client message only says the request came from another site", () =>
    {
        expect(new CsrfOriginException(COMPARED_ORIGINS).clientMessage).toBe("The request was sent from another site, so it was refused.");
    });

    test("it carries what the request said of where it came from, for the refusal's record, and the cause it was given", () =>
    {
        const cause = new Error("the reason underneath");
        const exception = new CsrfOriginException(COMPARED_ORIGINS, { cause: cause });

        expect(exception.comparedOrigins).toEqual(COMPARED_ORIGINS);
        expect(exception.cause).toBe(cause);
    });
});

describe("CsrfTokenMismatchException — a request with no token, or one that is not the session's", () =>
{
    test("is a 403 HttpException with the code csrf_token_mismatch", () =>
    {
        const exception = tokenRefusal(true, false);

        expect(exception).toBeInstanceOf(HttpException);
        expect(exception.statusCode).toBe(HttpStatus.FORBIDDEN);
        expect(exception.code).toBe("csrf_token_mismatch");
    });

    test("names itself in a way a minified build keeps", () =>
    {
        const exception = tokenRefusal(true, false);

        expect(exception.name).toBe("CsrfTokenMismatchException");
        expect(CsrfTokenMismatchException.displayName).toBe("CsrfTokenMismatchException");
        expect(readConstructorName(CsrfTokenMismatchException)).toBe("CsrfTokenMismatchException");
    });

    test.each([
        [true, false],
        [false, true],
        [true, true],
        [false, false],
    ])("it carries what the check found (from its own page: %p, a token sent: %p), with the origins it compared", (isFromOwnPage, hasSubmittedToken) =>
    {
        const exception = tokenRefusal(isFromOwnPage, hasSubmittedToken);

        expect([exception.isFromOwnPage, exception.hasSubmittedToken]).toEqual([isFromOwnPage, hasSubmittedToken]);
        expect(exception.comparedOrigins).toEqual(COMPARED_ORIGINS);
    });

    test.each([
        [
            "no token, from the application's own page",
            false,
            true,
            ["The request carried no CSRF token.", "A token in a JSON body is not read.", "Send the request again with the token in this response's X-CSRF-Token header"],
        ],
        [
            "no token, from a request that said nothing of where it came from",
            false,
            false,
            ["The request carried no CSRF token.", "in the X-CSRF-Token header or, from a form, in its _token field.", "Read the current token from one of the application's pages"],
        ],
        [
            "a token that is not the session's, from the application's own page",
            true,
            true,
            ["The request's CSRF token is not the session's current token.", "replaced when its user signs in or out", "Send the request again with the token in this response's X-CSRF-Token header"],
        ],
        [
            "a token that is not the session's, from a request that said nothing of where it came from",
            true,
            false,
            ["The request's CSRF token is not the session's current token.", "Read the current token from one of the application's pages"],
        ],
    ] as const)("the server message for %s says what was wrong and what the client does next", (_label, hasSubmittedToken, isFromOwnPage, phrases) =>
    {
        const message = tokenRefusal(isFromOwnPage, hasSubmittedToken).message;

        for (const phrase of phrases)
        {
            expect([phrase, message.includes(phrase)]).toEqual([phrase, true]);
        }
    });

    test("each of the four server messages differs from the other three", () =>
    {
        const messages = [tokenRefusal(true, true), tokenRefusal(true, false), tokenRefusal(false, true), tokenRefusal(false, false)].map((exception) => exception.message);

        expect(new Set(messages).size).toBe(4);
    });

    test.each([
        [false, true, "The request has no CSRF token. Reload the page and try again."],
        [false, false, "The request has no CSRF token. Reload the page and try again."],
        [true, true, "The request's CSRF token is invalid or has expired. Reload the page and try again."],
        [true, false, "The request's CSRF token is invalid or has expired. Reload the page and try again."],
    ])("its client message (a token sent: %p, from its own page: %p) says only whether the token was missing or invalid", (hasSubmittedToken, isFromOwnPage, clientMessage) =>
    {
        expect(tokenRefusal(isFromOwnPage, hasSubmittedToken).clientMessage).toBe(clientMessage);
    });

    test("it keeps the cause it was given", () =>
    {
        const cause = new Error("the reason underneath");

        expect(new CsrfTokenMismatchException({ isFromOwnPage: false, hasSubmittedToken: false, comparedOrigins: COMPARED_ORIGINS }, { cause: cause }).cause).toBe(cause);
    });
});

describe("The CSRF exceptions' client messages", () =>
{
    const EVERY_REFUSAL: readonly (readonly [string, HttpException])[] = [
        ["another site", new CsrfOriginException(COMPARED_ORIGINS)],
        ["no token, from the application's own page", tokenRefusal(true, false)],
        ["no token, from an unknown origin", tokenRefusal(false, false)],
        ["an invalid token, from the application's own page", tokenRefusal(true, true)],
        ["an invalid token, from an unknown origin", tokenRefusal(false, true)],
    ];

    test.each(EVERY_REFUSAL)("the client message for %s holds none of the server's detail", (_label, exception) =>
    {
        for (const phrase of SERVER_DETAIL_PHRASES)
        {
            expect([phrase, exception.clientMessage.toLowerCase().includes(phrase.toLowerCase())]).toEqual([phrase, false]);
        }
    });

    test.each(EVERY_REFUSAL)("the client message for %s is not the server's message", (_label, exception) =>
    {
        expect(exception.clientMessage).not.toBe(exception.message);
    });
});
