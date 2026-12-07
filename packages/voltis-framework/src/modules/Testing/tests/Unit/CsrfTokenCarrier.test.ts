import { describe, expect, test } from "bun:test";
import { CsrfTokenCarrier } from "@voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import type { CarriedRequest } from "@voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";

/**
 * The CSRF token handling both signed-in clients share. Every auth case
 * that writes depends on it sending the token the way `voltis/client`
 * does, so this file pins its mechanics against a scripted transport
 * that records each request and answers with the headers a case sets:
 * when it asks the token route, which requests carry the token, which
 * answer's token it keeps or which token it is handed, and how a case's
 * own headers and body go out.
 * `SignedInClient.test.ts` shows the CSRF check accepting what it sends.
 */

/** One request the scripted transport was handed, with the path it was sent to. */
type RecordedRequest = CarriedRequest & { readonly path: string };

/** A recorded request's method, path and the token it carried, or `null` when it carried none. */
function sentLine(request: RecordedRequest): readonly (string | null)[]
{
    const token: string | null = Object.hasOwn(request.headers, "X-CSRF-Token") ? request.headers["X-CSRF-Token"] ?? null : null;

    return [request.method, request.path, token];
}

/** A transport that records each request and answers each with the token `answerToken()` names, or none. */
function scriptedCarrier(answerToken: (path: string) => string | null = () => null): {
    readonly carrier: CsrfTokenCarrier<Headers>;
    readonly requests: RecordedRequest[];
}
{
    const requests: RecordedRequest[] = [];
    const carrier = new CsrfTokenCarrier<Headers>({
        send: async (path, request) =>
        {
            requests.push({ ...request, path: path });

            const token = answerToken(path);

            return new Headers(token === null ? {} : { "X-CSRF-Token": token });
        },
        headersOf: (answer) => answer,
    });

    return { carrier: carrier, requests: requests };
}

describe("CsrfTokenCarrier", () =>
{
    test("before its first write it asks the token route, then sends the token that route gave", async () =>
    {
        const { carrier, requests } = scriptedCarrier((path) => path === CsrfTokenCarrier.CSRF_TOKEN_PATH ? "token-1" : null);

        await carrier.send("post", "/sign-in");

        expect(requests.map(sentLine)).toEqual([
            ["GET", CsrfTokenCarrier.CSRF_TOKEN_PATH, null],
            ["POST", "/sign-in", "token-1"],
        ]);
        expect(carrier.csrfToken).toBe("token-1");
    });

    test("a GET and a HEAD carry no token and ask for none, and a write a case marks as sending none carries none", async () =>
    {
        const { carrier, requests } = scriptedCarrier();

        await carrier.send("GET", "/me");
        await carrier.send("HEAD", "/me");
        await carrier.send("POST", "/sign-in", { sendsCsrfToken: false });

        expect(requests.map(sentLine)).toEqual([
            ["GET", "/me", null],
            ["HEAD", "/me", null],
            ["POST", "/sign-in", null],
        ]);
    });

    test("it keeps the token of the latest answer that carried one, and keeps it through an answer that carried none", async () =>
    {
        const answered = ["token-1", null, "token-2"];
        const { carrier } = scriptedCarrier(() => answered.shift() ?? null);

        await carrier.send("GET", "/a");
        await carrier.send("GET", "/b");

        expect(carrier.csrfToken).toBe("token-1");

        await carrier.send("GET", "/c");

        expect(carrier.csrfToken).toBe("token-2");
    });

    test("forgetCsrfToken() drops the token held, so the next write asks the token route again", async () =>
    {
        const { carrier, requests } = scriptedCarrier(() => "token-1");

        await carrier.fetchCsrfToken();
        carrier.forgetCsrfToken();

        expect(carrier.csrfToken).toBeNull();

        await carrier.send("POST", "/sign-out");

        expect(requests.map((request) => request.path)).toEqual([CsrfTokenCarrier.CSRF_TOKEN_PATH, CsrfTokenCarrier.CSRF_TOKEN_PATH, "/sign-out"]);
    });

    test("holdCsrfToken() holds a token read elsewhere, which the next write sends without asking the token route", async () =>
    {
        const { carrier, requests } = scriptedCarrier();

        carrier.holdCsrfToken("token-from-another-client");
        await carrier.send("POST", "/sign-out");

        expect(carrier.csrfToken).toBe("token-from-another-client");
        expect(requests.map(sentLine)).toEqual([["POST", "/sign-out", "token-from-another-client"]]);
    });

    test("every request comes from the app's own page and asks for JSON, a JSON body is sent with its type, and a case's headers go over them", async () =>
    {
        const { carrier, requests } = scriptedCarrier(() => "token-1");

        await carrier.send("POST", "/sign-up", { json: { email: "ada@example.test" } });
        await carrier.send("POST", "/sign-up", { headers: { "Sec-Fetch-Site": "cross-site", "Accept": "text/html" } });

        const [, signUp, crossSite] = requests;

        expect(signUp?.headers).toEqual({
            "Accept": "application/json",
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
            "X-CSRF-Token": "token-1",
        });
        expect(signUp?.body).toBe(JSON.stringify({ email: "ada@example.test" }));
        expect([crossSite?.headers["Sec-Fetch-Site"], crossSite?.headers["Accept"], crossSite?.body]).toEqual(["cross-site", "text/html", undefined]);
    });
});
