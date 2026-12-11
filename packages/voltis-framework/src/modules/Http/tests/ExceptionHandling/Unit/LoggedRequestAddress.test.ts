import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import { DefaultExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/DefaultExceptionHandler";
import { LoggedRequestAddress } from "#voltis/modules/Http/ExceptionHandling/LoggedRequestAddress";
import { writeExceptionReport } from "#voltis/modules/Http/ExceptionHandling/writeExceptionReport";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import { HttpServer } from "#voltis/modules/Server/HttpServer";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { defaultTestExpander, testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * `LoggedRequestAddress` is a request's address as a log may hold it:
 * the value of every query parameter whose name contains `token`,
 * `password`, `secret` or `signature`, in any case, is hidden. A link the
 * application mails out carries a one-time token in its query, so without
 * this an error on a reset page would keep the token in the log for as
 * long as the log is kept. These cases pin how a parameter is judged by
 * its name (as the query parser reads it, escapes and all), what is kept
 * as it was sent, and that each of the three places that write a
 * request's address into a log writes it this way: the default exception
 * handler's report, `writeExceptionReport()`, and the server's own record
 * of a request that failed before the kernel.
 */

const SECRET: string = "LINK-TOKEN-THAT-MUST-NOT-BE-LOGGED";

/** Every record the capturing logger holds, as plain values, to search for the secret. */
function writtenText(records: readonly LogRecord[]): string
{
    return JSON.stringify(records.map((record) => [record.message, record.context]));
}

describe("LoggedRequestAddress.hidingSecrets() — what is hidden", () =>
{
    test.each([
        ["a token", `/reset-password?token=${SECRET}`, "/reset-password?token=[hidden]"],
        ["a name that holds token, in mixed case, among other parameters", `/x?page=2&Reset_Token=${SECRET}&q=tea`, "/x?page=2&Reset_Token=[hidden]&q=tea"],
        ["a name in capitals", `/x?TOKEN=${SECRET}`, "/x?TOKEN=[hidden]"],
        ["a password inside bracket notation, written with escapes", `/x?user%5Bpassword%5D=${SECRET}&name=Ada`, "/x?user%5Bpassword%5D=[hidden]&name=Ada"],
        ["a name written wholly in escapes, judged as the name it stands for", `/x?%74oken=${SECRET}`, "/x?%74oken=[hidden]"],
        ["a signature", `/download/a.pdf?expires=17&signature=${SECRET}`, "/download/a.pdf?expires=17&signature=[hidden]"],
        ["a client secret", `/x?client_secret=${SECRET}`, "/x?client_secret=[hidden]"],
        ["an empty value, which is still hidden", "/x?token=", "/x?token=[hidden]"],
        ["a value that holds '=', as base64 padding does, hidden whole", `/x?token=${SECRET}==`, "/x?token=[hidden]"],
        ["a name given twice, each value hidden", `/x?token=${SECRET}&token=${SECRET}`, "/x?token=[hidden]&token=[hidden]"],
        ["empty pairs around a secret, kept as they were sent", `/x?&&token=${SECRET}&`, "/x?&&token=[hidden]&"],
        ["a name whose escapes cannot be decoded, judged by the text it was sent as", `/x?%ZZtoken=${SECRET}`, "/x?%ZZtoken=[hidden]"],
        ["a name that holds a part only once it is lowered, through a letter that lowers to an ASCII one", `/x?TO\u212AEN=${SECRET}`, `/x?TO\u212AEN=[hidden]`],
        ["a full URL, whose scheme, host, port and path are kept", `http://127.0.0.1:8080/reset?token=${SECRET}&next=%2Fhome`, "http://127.0.0.1:8080/reset?token=[hidden]&next=%2Fhome"],
    ])("hides %s", (_label, address, expected) =>
    {
        expect(LoggedRequestAddress.hidingSecrets(address)).toBe(expected);
    });

    test("hides a value by a name that only contains a part, so a little more is hidden rather than a secret kept", () =>
    {
        expect(LoggedRequestAddress.hidingSecrets("/x?tokens_left=3&passwordless=1")).toBe("/x?tokens_left=[hidden]&passwordless=[hidden]");
    });
});

describe("LoggedRequestAddress.hidingSecrets() — what is kept as it was sent", () =>
{
    test.each([
        ["an address with no query", "/no-query"],
        ["an address whose query is empty", "/x?"],
        ["a name with no value, which holds nothing to hide", "/x?token"],
        ["parameters whose names hold no secret part", "/search?q=tea&page=2"],
        ["a name whose escapes cannot be decoded and that holds no secret part", "/x?a=1&%E0%A4%A=kept-as-sent"],
        ["a value that names a secret but sits under a name that does not", "/x?note=token%3Dvisible"],
        ["a name joined by '+', which the query parser reads as a space, so it names no password field", "/x?pass+word=kept"],
    ])("keeps %s", (_label, address) =>
    {
        expect(LoggedRequestAddress.hidingSecrets(address)).toBe(address);
    });
});

describe("The places that write a request's address into a log", () =>
{
    let transport: CapturingTransport;
    let restoreLogger: () => void;
    const startedServers: HttpServer[] = [];

    beforeEach(() =>
    {
        const capture = installCapturingLogger();

        transport = capture.transport;
        restoreLogger = capture.restore;
    });

    afterEach(async () =>
    {
        for (const server of startedServers.splice(0))
        {
            await server.stop({ httpDrainTimeoutMs: 0 });
        }

        restoreLogger();
    });

    /** A server on an address the system picks, whose one route fails. */
    function startServerWithFailingRoute(): HttpServer
    {
        const router = new Router();

        router.get("/explode", () =>
        {
            throw new Error("The route failed on purpose.");
        });

        const server = new HttpServer({
            router: router.compile(createTestServiceContainer()),
            middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
            corsRequestProcessor: null,
            serviceContainer: createTestServiceContainer(),
            trustedProxyResolver: ForwardedHeaderResolver.disabled(),
            cookieManager: CookieManager.plaintext(),
            securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy(),
            globalMaxBodySize: null,
            inputExpander: defaultTestExpander,
        });

        server.start("127.0.0.1", 0);
        startedServers.push(server);

        return server;
    }

    test("the default exception handler's report of a failed request writes its address with the token hidden and the other parameter kept", async () =>
    {
        const context = testContext(new Request(`http://app.test/reset?token=${SECRET}&page=2`));

        new DefaultExceptionHandler().report(new Error("The reset page failed."), context);

        const records = await recordsCapturedOnChannel(transport, "HTTP");

        expect(records.map((record) => record.message)).toEqual(["Unhandled exception on GET /reset?token=[hidden]&page=2"]);
        expect((records[0]?.context as { readonly url?: unknown }).url).toBe("/reset?token=[hidden]&page=2");
        expect(writtenText(records)).not.toContain(SECRET);
    });

    test("writeExceptionReport() writes the address with the token hidden, for every report an application's handler makes", async () =>
    {
        const context = testContext(new Request(`http://app.test/reset?reset_token=${SECRET}&page=2`));

        writeExceptionReport(ExceptionReport.error("The reset page failed."), context);

        const records = await recordsCapturedOnChannel(transport, "HTTP");

        expect((records[0]?.context as { readonly url?: unknown }).url).toBe("/reset?reset_token=[hidden]&page=2");
        expect(writtenText(records)).not.toContain(SECRET);
    });

    test("a request that fails inside the kernel is answered with a 500, and the record of it holds the address with the token hidden", async () =>
    {
        const server = startServerWithFailingRoute();
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/explode?token=${SECRET}&page=2&reset_Token=${SECRET}`);
        const records = await recordsCapturedOnChannel(transport, "HTTP");

        expect(response.status).toBe(500);
        expect(records.map((record) => record.message)).toContain("Unhandled exception on GET /explode?token=[hidden]&page=2&reset_Token=[hidden]");
        expect(writtenText(records)).not.toContain(SECRET);
    });

    test("the server's own record of a request that failed before the kernel holds the address with the token hidden", async () =>
    {
        const server = startServerWithFailingRoute();

        // PROPFIND is outside the methods the framework supports, so the
        // request fails as it is built, before the kernel can answer it.
        const response = await fetch(`http://127.0.0.1:${server.boundPort}/explode?token=${SECRET}&page=2`, { method: "PROPFIND" });
        const records = await recordsCapturedOnChannel(transport, "Server");
        const failureRecord = records.find((record) => record.message.startsWith("Request dispatch failed before the HTTP kernel"));

        expect(response.status).toBe(500);
        expect((failureRecord?.context as { readonly url?: unknown }).url).toBe(`http://127.0.0.1:${server.boundPort}/explode?token=[hidden]&page=2`);
        expect(writtenText(records)).not.toContain(SECRET);
    });
});
