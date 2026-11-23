import { describe, expect, test } from "bun:test";

import { RedirectedRequestError } from "@voltis/modules/Client/Errors/RedirectedRequestError";
import { RequestFailedError } from "@voltis/modules/Client/Errors/RequestFailedError";
import { ValidationFailedError } from "@voltis/modules/Client/Errors/ValidationFailedError";
import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeClientPage } from "@voltis/modules/Testing/Internal/Client/FakeClientPage";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * The client and the framework's answers, held to each other: the
 * client's fetch is handed a real HTTP kernel, so what the default
 * exception handler sends is what the client reads. A change to the
 * validation answer's shape, or to the JSON error envelope, fails here
 * rather than in a page.
 */

const ORIGIN = "https://app.example.com";

function clientOver(harness: SessionKernelHarness): VoltisClient
{
    return new VoltisClient({
        page: new FakeClientPage({ origin: ORIGIN, csrfToken: "token" }),
        fetch: async (address, init) =>
        {
            const url = new URL(address);
            const sent = await harness.send(`${url.pathname}${url.search}`, {
                method: init.method ?? "GET",
                headers: Object.fromEntries(new Headers(init.headers).entries()),
                ...(typeof init.body === "string" ? { body: init.body } : {}),
            });

            return sent.response;
        },
    });
}

describe("the client reading the framework's own answers", () =>
{
    SessionTestWiring.installIsolation();

    function harnessWithRoutes(): SessionKernelHarness
    {
        ensureTestLoggerBootstrapped();

        const harness = SessionKernelHarness.create();

        harness.plainRoute("GET", "/data/events", (context) => context.response.json([{ id: 1, title: "Launch" }]));
        harness.plainRoute("POST", "/action/events", () =>
        {
            throw new ValidationException({ "title": ["The title is required."], "tags.0": ["The tag is too long."] }, "The title is required.");
        });
        harness.plainRoute("GET", "/data/events/42", () =>
        {
            throw new NotFoundException();
        });
        harness.plainRoute("GET", "/data/search", () =>
        {
            throw new ValidationException({ from: ["The from date is not a date."] }, "The from date is not a date.");
        });
        harness.plainRoute("GET", "/data/explodes", () =>
        {
            throw new Error("the database is down: secret detail");
        });
        harness.plainRoute("POST", "/action/moved", (context) => context.redirect.to("/action/elsewhere"));

        return harness;
    }

    test("a 2xx answer's status and JSON are what the client gives back", async () =>
    {
        expect(await clientOver(harnessWithRoutes()).get<readonly { readonly id: number; readonly title: string }[]>("/data/events")).toEqual({
            ok: true,
            status: 200,
            data: [{ id: 1, title: "Launch" }],
        });
    });

    test("the default handler's 422 reads as a ValidationFailedError, with the message without its status, and each field's messages", async () =>
    {
        const response = await clientOver(harnessWithRoutes()).post("/action/events", { title: "" });

        expect([response.ok, response.status]).toEqual([false, 422]);

        const failure = response.ok ? null : response.error;

        // The JSON envelope's message is the status followed by the
        // message; the client leaves the status out of the message and
        // keeps it as the error's status.
        expect(failure).toBeInstanceOf(ValidationFailedError);
        expect(failure?.message).toBe("The title is required.");
        expect(failure?.status).toBe(422);
        expect({ ...failure?.fields }).toEqual({ "title": ["The title is required."], "tags.0": ["The tag is too long."] });
    });

    test("the default handler's 422 for a read is thrown as a ValidationFailedError, with the message without its status, and each field's messages", async () =>
    {
        const failure = await FailureCapture.rejection(async () => await clientOver(harnessWithRoutes()).get("/data/search?from=soon"), ValidationFailedError);

        expect([failure.status, failure.message]).toEqual([422, "The from date is not a date."]);
        expect({ ...failure.fields }).toEqual({ from: ["The from date is not a date."] });
    });

    test("a 404 in the framework's JSON envelope is thrown with its status and that envelope", async () =>
    {
        const failure = await FailureCapture.rejection(async () => await clientOver(harnessWithRoutes()).get("/data/events/42"), RequestFailedError);

        expect(failure.status).toBe(404);
        expect(failure.body).toEqual({ code: "not_found", message: "404 Not Found" });
    });

    test("an unmatched path's 404 is thrown the same way, with the envelope a thrown NotFoundException gets", async () =>
    {
        const client = clientOver(harnessWithRoutes());
        const unmatched = await FailureCapture.rejection(async () => await client.get("/data/nothing-here"), RequestFailedError);
        const thrown = await FailureCapture.rejection(async () => await client.get("/data/events/42"), RequestFailedError);

        expect(unmatched.status).toBe(404);
        expect(unmatched.body).toEqual({ code: "not_found", message: "404 Not Found" });
        expect(unmatched.body).toEqual(thrown.body);
    });

    test("a 500 is thrown with the envelope, which holds none of the error's own detail", async () =>
    {
        const failure = await FailureCapture.rejection(async () => await clientOver(harnessWithRoutes()).get("/data/explodes"), RequestFailedError);

        expect(failure.status).toBe(500);
        expect(JSON.stringify(failure.body)).not.toContain("secret detail");
        expect(typeof (failure.body as { readonly message?: unknown }).message).toBe("string");
    });

    test("a redirect the kernel answers with is thrown, not followed", async () =>
    {
        const failure = await FailureCapture.rejection(async () => await clientOver(harnessWithRoutes()).post("/action/moved", {}), RedirectedRequestError);

        expect([failure.method, failure.path]).toEqual(["POST", "/action/moved"]);
    });
});
