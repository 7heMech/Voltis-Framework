import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { ClientError } from "@voltis/modules/Client/Errors/ClientError";
import { CrossOriginRequestError } from "@voltis/modules/Client/Errors/CrossOriginRequestError";
import { CsrfTokenUnavailableError } from "@voltis/modules/Client/Errors/CsrfTokenUnavailableError";
import { EmailUnverifiedError } from "@voltis/modules/Client/Errors/EmailUnverifiedError";
import { RedirectedRequestError } from "@voltis/modules/Client/Errors/RedirectedRequestError";
import { RequestFailedError } from "@voltis/modules/Client/Errors/RequestFailedError";
import { RequestTimedOutError } from "@voltis/modules/Client/Errors/RequestTimedOutError";
import { UnauthenticatedError } from "@voltis/modules/Client/Errors/UnauthenticatedError";
import { ValidationFailedError } from "@voltis/modules/Client/Errors/ValidationFailedError";
import type { ClientRequestOptions } from "@voltis/modules/Client/Types/ClientRequestOptions";
import type { ClientResponse } from "@voltis/modules/Client/Types/ClientResponse";
import type { ClientValidationFailure } from "@voltis/modules/Client/Types/ClientValidationFailure";
import type { VoltisClientOptions } from "@voltis/modules/Client/Types/VoltisClientOptions";
import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeClientPage } from "@voltis/modules/Testing/Internal/Client/FakeClientPage";
import { ScriptedFetch } from "@voltis/modules/Testing/Internal/Client/ScriptedFetch";
import { TimerRecorder } from "@voltis/modules/Testing/Internal/Timers/TimerRecorder";

/**
 * What the browser client sends and what it makes of each answer. A
 * page's scripts call the application they were loaded from, with JSON
 * both ways, the session's cookie, and on every method but `GET` the
 * CSRF token: the one the last answer carried, else the page's meta
 * tag's, else one asked of `csrfTokenPath` first. A request refused
 * for its token is sent once more with the token the refusal carried,
 * and never a third time. A form that needs correcting is an outcome,
 * handed back with `ok` false by the methods that send input, and
 * thrown with its fields' messages by the two that send none; a `401`
 * and a `403` for an unverified email address each run the
 * application's own handler and then throw; every other failure is
 * thrown, with what the server sent; and a redirect is never followed,
 * so the token never goes anywhere else. A call waits for the server
 * for its time limit and no longer, and a call given a signal is ended
 * by it, with the signal's own reason.
 */

const ORIGIN = "https://app.example.com";
const TOKEN = "csrf-token-value";
const TOKEN_PATH = "/data/csrf-token";

/** The body of the `403` the server refuses a missing or out-of-date CSRF token with. */
const CSRF_REFUSAL_BODY = { code: "csrf_token_mismatch", message: "403 The page has expired. Reload it and try again." } as const;

/** The body of the `403` a route that needs a verified email address answers a user whose address is not verified with. */
const EMAIL_UNVERIFIED_BODY = { code: "email_unverified", message: "403 Your email address must be verified first." } as const;

const UNAUTHENTICATED_BODY = { code: "unauthenticated", message: "401 Unauthorized" } as const;

type InputMethod = "post" | "put" | "patch";

/** Every method a page's script calls, by the client's method name. */
const EVERY_METHOD_NAME: Array<"get" | "delete" | InputMethod> = ["get", "delete", "post", "put", "patch"];

/** Every method that sends the CSRF token, by the client's method name. */
const TOKEN_SENDING_METHOD_NAMES: Array<"delete" | InputMethod> = ["delete", "post", "put", "patch"];

/** Answers the next request with `body` as JSON at `status`, carrying `csrfToken` in its `X-CSRF-Token` header. */
function answerJsonCarryingToken(scripted: ScriptedFetch, status: number, body: unknown, csrfToken: string): ScriptedFetch
{
    return scripted.answerWith(() => new Response(JSON.stringify(body), {
        status: status,
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    }));
}

/** Answers the next request as the server refuses one for its CSRF token, handing over the current token. */
function answerTokenRefusal(scripted: ScriptedFetch, currentToken: string): ScriptedFetch
{
    return answerJsonCarryingToken(scripted, 403, CSRF_REFUSAL_BODY, currentToken);
}

/**
 * Scripts the next answer with `status` and `headers` and a body that
 * has not finished arriving: the client reads the headers at once, and
 * waits for the body until the case calls `finish()`. It is how a case
 * keeps a request on its way for as long as the case needs.
 */
function answerWithBodyHeldBack(scripted: ScriptedFetch, status: number, headers: Readonly<Record<string, string>>): { readonly finish: () => void }
{
    const bodyControllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const heldBody = new ReadableStream<Uint8Array>({
        start: function(controller)
        {
            bodyControllers.push(controller);
        },
    });

    scripted.answerWith(() => new Response(heldBody, { status: status, headers: { ...headers } }));

    return {
        finish: function(): void
        {
            for (const bodyController of bodyControllers)
            {
                bodyController.close();
            }
        },
    };
}

/**
 * Lets every piece of work already queued run, so a case can see what a
 * call has done by now: a call that does not wait for something has
 * settled by the time this returns.
 */
async function yieldToQueuedWork(): Promise<void>
{
    await new Promise<void>((resolveYield) => setImmediate(resolveYield));
}

/** The method, the path and the token of each request a page sent, in order: what a case reads the exchange by. */
function exchangeOf(scripted: ScriptedFetch): readonly (readonly [string, string, string | null])[]
{
    return scripted.requests.map((request) => [request.method, new URL(request.address).pathname, request.headers["x-csrf-token"] ?? null] as const);
}

/** A client over `scripted` with the options a case gives, on a page with no meta tag unless the options name a page. */
function clientWithOptions(scripted: ScriptedFetch, options: Omit<VoltisClientOptions, "fetch"> = {}): VoltisClient
{
    return new VoltisClient({ page: new FakeClientPage({ origin: ORIGIN }), ...options, fetch: scripted.fetch });
}

function clientWith(scripted: ScriptedFetch, csrfToken: string | null = TOKEN): VoltisClient
{
    return new VoltisClient({ fetch: scripted.fetch, page: new FakeClientPage({ origin: ORIGIN, csrfToken: csrfToken }) });
}

/** A client whose calls wait with no time limit, so a call's request carries only the signal its caller gave. */
function clientWithNoTimeLimit(scripted: ScriptedFetch): VoltisClient
{
    return new VoltisClient({ fetch: scripted.fetch, page: new FakeClientPage({ origin: ORIGIN, csrfToken: TOKEN }), timeoutMs: null });
}

/** Calls `method` on `client` with `input`, as a page's script does. */
async function callWithInput(client: VoltisClient, method: InputMethod, path: string, input?: object): Promise<ClientResponse<unknown> | ClientValidationFailure>
{
    switch (method)
    {
        case "post":
            return await client.post(path, input as Record<string, unknown> | undefined);
        case "put":
            return await client.put(path, input as Record<string, unknown> | undefined);
        case "patch":
            return await client.patch(path, input as Record<string, unknown> | undefined);
    }
}

/** Calls `method` on `client` as a page's script does, with `signal` as its option when one is given. */
function callWithSignal(client: VoltisClient, method: "get" | "delete" | InputMethod, signal: AbortSignal | null): Promise<unknown>
{
    const options: ClientRequestOptions | undefined = signal === null ? undefined : { signal: signal };

    switch (method)
    {
        case "get":
            return client.get("/data/events", options);
        case "delete":
            return client.delete("/action/events/7", options);
        case "post":
            return client.post("/action/events", { title: "Launch" }, options);
        case "put":
            return client.put("/action/events/7", { title: "Launch" }, options);
        case "patch":
            // With no input, so the options are still read as the last argument.
            return client.patch("/action/events/7", undefined, options);
    }
}

describe("VoltisClient", () =>
{
    describe("what each method sends", () =>
    {
        test.each([
            ["get", "GET"],
            ["delete", "DELETE"],
        ] as const)("%s() sends %s to the path read against the page's origin, asking for JSON, with the session's cookie, and never follows a redirect", async (methodName, httpMethod) =>
        {
            const scripted = new ScriptedFetch().answerJson(200, { ok: true });

            await clientWith(scripted)[methodName]("/data/events?page=2");

            expect(scripted.latest).toMatchObject({
                address: `${ORIGIN}/data/events?page=2`,
                method: httpMethod,
                credentials: "same-origin",
                redirect: "manual",
                body: null,
            });
            expect(scripted.latest.headers["accept"]).toBe("application/json");
            expect(scripted.latest.headers["content-type"]).toBeUndefined();
        });

        test.each(["post", "put", "patch"] as const)("%s() sends its input as JSON with its Content-Type", async (method) =>
        {
            const scripted = new ScriptedFetch().answerJson(201, { id: 7 });

            await callWithInput(clientWith(scripted), method, "/action/events", { title: "Launch", tags: ["a", "b"] });

            expect(scripted.latest.method).toBe(method.toUpperCase());
            expect(scripted.latest.headers["content-type"]).toBe("application/json");
            expect(JSON.parse(scripted.latest.body ?? "")).toEqual({ title: "Launch", tags: ["a", "b"] });
            expect(scripted.latest.credentials).toBe("same-origin");
            expect(scripted.latest.redirect).toBe("manual");
        });

        test("post() with no input sends no body and no Content-Type", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204);

            await clientWith(scripted).post("/action/events/7/archive");

            expect(scripted.latest.body).toBeNull();
            expect(scripted.latest.headers["content-type"]).toBeUndefined();
        });
    });

    describe("the CSRF token", () =>
    {
        test.each(["post", "put", "patch"] as const)("%s() sends the token from the page's meta tag as X-CSRF-Token", async (method) =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204);

            await callWithInput(clientWith(scripted), method, "/action/events", {});

            expect(scripted.latest.headers["x-csrf-token"]).toBe(TOKEN);
        });

        test("delete() sends it too", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204);

            await clientWith(scripted).delete("/action/events/7");

            expect(scripted.latest.headers["x-csrf-token"]).toBe(TOKEN);
        });

        test("get() never sends it, and never looks for it", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(200, []);
            const page = new FakeClientPage({ origin: ORIGIN, csrfToken: TOKEN });

            await new VoltisClient({ fetch: scripted.fetch, page: page }).get("/data/events");

            expect(scripted.latest.headers["x-csrf-token"]).toBeUndefined();
            expect(page.selectorsAsked).toEqual([]);
        });

        test.each([
            ["no meta tag", null],
            ["an empty one", ""],
        ])("a page with %s sends no token header at all", async (_label, csrfToken) =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204);

            await clientWith(scripted, csrfToken).post("/action/events", {});

            expect(Object.keys(scripted.latest.headers)).not.toContain("x-csrf-token");
        });
    });

    describe("a 2xx answer", () =>
    {
        test("gives ok, its status and its body, parsed, as data", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(200, [{ id: 1, title: "Launch" }]);

            expect(await clientWith(scripted).get<readonly { readonly id: number; readonly title: string }[]>("/data/events")).toEqual({
                ok: true,
                status: 200,
                data: [{ id: 1, title: "Launch" }],
            });
        });

        test.each([
            ["get", 203],
            ["delete", 202],
            ["delete", 200],
        ] as const)("from %s() gives the answer's own status, %d", async (methodName, status) =>
        {
            const scripted = new ScriptedFetch().answerJson(status, { done: true });
            const client = clientWith(scripted);
            const answer = methodName === "get" ? await client.get("/data/events") : await client.delete("/action/events/7");

            expect(answer).toEqual({ ok: true, status: status, data: { done: true } });
        });

        test("with no body has undefined as its data, and a JSON null has null", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204).answerJson(200, null);
            const client = clientWith(scripted);

            expect(await client.get("/data/nothing")).toEqual({ ok: true, status: 204, data: undefined });
            expect(await client.get("/data/null")).toEqual({ ok: true, status: 200, data: null });
        });

        test.each([
            ["post", 201],
            ["put", 200],
            ["patch", 202],
        ] as const)("from %s() gives ok, the answer's status, %d, and its parsed body", async (method, status) =>
        {
            const scripted = new ScriptedFetch().answerJson(status, { id: 9 });

            expect(await callWithInput(clientWith(scripted), method, "/action/events", { title: "Launch" })).toEqual({ ok: true, status: status, data: { id: 9 } });
        });

        test("with a body that is not JSON is thrown, naming the request, with the text as the body", async () =>
        {
            const scripted = new ScriptedFetch().answerText(200, "<html>a page</html>").answerText(201, "created");
            const client = clientWith(scripted);

            const fromGet = await FailureCapture.rejection(async () => await client.get("/data/events"), RequestFailedError);
            const fromPost = await FailureCapture.rejection(async () => await client.post("/action/events", {}), RequestFailedError);

            expect(fromGet.message).toBe("The server answered GET /data/events with 200 and a body that is not JSON.");
            expect([fromGet.status, fromGet.body]).toEqual([200, "<html>a page</html>"]);
            expect([fromPost.status, fromPost.body]).toEqual([201, "created"]);
        });
    });

    describe("a 422 in the framework's validation shape", () =>
    {
        test.each(["post", "put", "patch"] as const)("%s() hands it back, not thrown, with ok false, status 422, the server's message and each field's messages", async (method) =>
        {
            const scripted = new ScriptedFetch().answerJson(422, {
                message: "The title is required.",
                errors: { "title": ["The title is required."], "tags.0": ["The tag is too long.", "The tag is taken."] },
            });
            const response = await callWithInput(clientWith(scripted), method, "/action/events", {});

            expect([response.ok, response.status]).toEqual([false, 422]);

            const failure = response.ok ? null : response.error;

            expect(failure).toBeInstanceOf(ValidationFailedError);
            expect(failure?.message).toBe("The title is required.");
            expect(failure?.code).toBe("client-validation-failed");
            expect({ ...failure?.fields }).toEqual({ "title": ["The title is required."], "tags.0": ["The tag is too long.", "The tag is taken."] });
        });

        test("the 422 the framework's JSON envelope starts the message with is left out, and is the error's status", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(422, { message: "422 The title is required.", errors: { title: ["The title is required."] } });
            const response = await clientWith(scripted).post("/action/events", {});
            const failure = response.ok ? null : response.error;

            expect(failure?.message).toBe("The title is required.");
            expect(failure?.status).toBe(422);
        });

        test.each([
            ["digits that are not the status", "4220 tickets were asked for."],
            ["the status with no space after it", "422The title is required."],
            ["the status further in", "Refused with 422 because the title is missing."],
            ["another status", "400 The title is required."],
        ])("a message with %s is kept as the server sent it", async (_label, sentMessage) =>
        {
            const scripted = new ScriptedFetch().answerJson(422, { message: sentMessage, errors: { title: ["Required."] } });
            const response = await clientWith(scripted).post("/action/events", {});

            expect(response.ok ? null : response.error.message).toBe(sentMessage);
        });

        test("with no message of its own is given a plain one", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(422, { errors: { title: ["Required."] } });
            const response = await clientWith(scripted).post("/action/events", {});

            expect(response.ok ? null : response.error.message).toBe("The input was not valid.");
        });

        test("its fields are frozen, have no prototype, and a field named like a property every object has is only a field", async () =>
        {
            const scripted = new ScriptedFetch().answerWith(() => new Response(
                "{\"errors\":{\"__proto__\":[\"Bad.\"],\"constructor\":[\"Also bad.\"],\"title\":[\"Required.\"]}}",
                { status: 422, headers: { "Content-Type": "application/json" } }
            ));
            const response = await clientWith(scripted).post("/action/events", {});
            const fields: Readonly<Record<string, readonly string[] | undefined>> = response.ok ? {} : response.error.fields;

            expect(Object.getPrototypeOf(fields)).toBeNull();
            expect(Object.isFrozen(fields)).toBe(true);
            expect(Object.isFrozen(fields["title"])).toBe(true);
            expect(Object.keys(fields).sort()).toEqual(["__proto__", "constructor", "title"]);
            expect(fields["__proto__"]).toEqual(["Bad."]);
            expect(fields["constructor"]).toEqual(["Also bad."]);
            expect(({} as Record<string, unknown>)["title"]).toBeUndefined();
        });

        test.each([
            ["errors that are not an object", { errors: ["Required."] }],
            ["errors missing", { message: "Invalid." }],
            ["a field whose messages are not a list", { errors: { title: "Required." } }],
            ["a field whose list holds something that is not text", { errors: { title: ["Required.", 5] } }],
            ["a body that is a list", [{ title: "Required." }]],
        ])("is thrown when it holds %s, which is not the validation shape", async (_label, body) =>
        {
            const scripted = new ScriptedFetch().answerJson(422, body);
            const failure = await FailureCapture.rejection(async () => await clientWith(scripted).post("/action/events", {}), RequestFailedError);

            expect([failure.status, failure.body]).toEqual([422, body]);
        });

        test("is thrown when its body is not JSON", async () =>
        {
            const scripted = new ScriptedFetch().answerText(422, "Unprocessable");
            const failure = await FailureCapture.rejection(async () => await clientWith(scripted).post("/action/events", {}), RequestFailedError);

            expect([failure.status, failure.body]).toEqual([422, "Unprocessable"]);
        });

        test.each(["get", "delete"] as const)("from %s(), which sends no input and hands back no failure, is thrown with its status, its message and each field's messages", async (methodName) =>
        {
            const scripted = new ScriptedFetch().answerJson(422, {
                message: "422 The size must be a number.",
                errors: { size: ["The size must be a number.", "The size must be at least 1."] },
            });
            const failure = await FailureCapture.rejection(async () => await clientWith(scripted)[methodName]("/data/events?size=many"), ValidationFailedError);

            expect([failure.status, failure.message, failure.code]).toEqual([422, "The size must be a number.", "client-validation-failed"]);
            expect({ ...failure.fields }).toEqual({ size: ["The size must be a number.", "The size must be at least 1."] });
        });

        test.each(["get", "delete"] as const)("from %s(), a 422 that is not in the validation shape is thrown as the request's failure, with its body", async (methodName) =>
        {
            const body = { message: "422 Unprocessable" };
            const scripted = new ScriptedFetch().answerJson(422, body);
            const failure = await FailureCapture.rejection(async () => await clientWith(scripted)[methodName]("/data/events/x"), RequestFailedError);

            expect([failure.status, failure.body]).toEqual([422, body]);
        });

        test.each(["get", "delete", "post"] as const)("from %s(), another status whose body is in the validation shape is the request's failure: only a 422 is a validation failure", async (methodName) =>
        {
            const body = { message: "400 Bad Request", errors: { size: ["The size must be a number."] } };
            const client = clientWith(new ScriptedFetch().answerJson(400, body));
            const send = client[methodName].bind(client) as (path: string) => Promise<unknown>;
            const failure = await FailureCapture.rejection(async () => await send("/data/events?size=many"), RequestFailedError);

            expect([failure.status, failure.body]).toEqual([400, body]);
        });
    });

    describe("any other failure", () =>
    {
        test.each([
            ["a 404 with the framework's JSON envelope", 404, { message: "404 Not Found" }],
            ["a 500 with the framework's JSON envelope", 500, { message: "Server Error", requestId: "req-1" }],
        ])("%s is thrown with its status and its body", async (_label, status, body) =>
        {
            const scripted = new ScriptedFetch().answerJson(status, body).answerJson(status, body);
            const client = clientWith(scripted);

            const fromGet = await FailureCapture.rejection(async () => await client.get("/data/events"), RequestFailedError);
            const fromPost = await FailureCapture.rejection(async () => await client.post("/action/events", {}), RequestFailedError);

            expect(fromGet.message).toBe(`The server answered GET /data/events with ${status}.`);
            expect([fromGet.status, fromGet.body, fromGet.code]).toEqual([status, body, "client-request-failed"]);
            expect(fromPost.message).toBe(`The server answered POST /action/events with ${status}.`);
        });

        test("an answer with no body is thrown with a body of null", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(503);
            const failure = await FailureCapture.rejection(async () => await clientWith(scripted).get("/data/events"), RequestFailedError);

            expect([failure.status, failure.body]).toEqual([503, null]);
        });

        test.each([
            ["a 302 with its own status", (scripted: ScriptedFetch) => scripted.answerEmpty(302, { Location: "https://elsewhere.example/" })],
            ["a 303 with its own status", (scripted: ScriptedFetch) => scripted.answerEmpty(303, { Location: "/login" })],
            ["a browser's opaque answer for a redirect it did not follow", (scripted: ScriptedFetch) => scripted.answerOpaqueRedirect()],
        ])("a redirect, as %s, is thrown and not followed", async (_label, script) =>
        {
            const scripted = new ScriptedFetch();

            script(scripted);

            const failure = await FailureCapture.rejection(async () => await clientWith(scripted).post("/action/events", {}), RedirectedRequestError);

            expect([failure.method, failure.path, failure.code]).toEqual(["POST", "/action/events", "client-request-redirected"]);
            expect(scripted.requests.length).toBe(1);
        });

        test("fetch()'s own failure, when nothing could be sent, is passed on unchanged", async () =>
        {
            const networkFailure = new TypeError("Failed to fetch");
            const scripted = new ScriptedFetch().failWith(networkFailure);

            expect(await FailureCapture.rejection(async () => await clientWith(scripted).get("/data/events"))).toBe(networkFailure);
        });
    });

    describe("a signal", () =>
    {
        const EVERY_METHOD: Array<"get" | "delete" | InputMethod> = ["get", "delete", "post", "put", "patch"];

        test.each(EVERY_METHOD)("given to %s() on a client with no time limit is the one its request is sent with", async (method) =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204);
            const signal = new AbortController().signal;

            await callWithSignal(clientWithNoTimeLimit(scripted), method, signal);

            expect(scripted.latest.signal).toBe(signal);
        });

        test.each(EVERY_METHOD)("%s() given none, on a client with no time limit, sends its request with none", async (method) =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204);

            await callWithSignal(clientWithNoTimeLimit(scripted), method, null);

            expect(scripted.latest.signal).toBeNull();
        });

        test.each(EVERY_METHOD)("aborting it ends %s() with the signal's reason, which is fetch()'s own error, passed on unchanged", async (method) =>
        {
            const controller = new AbortController();
            const call = callWithSignal(clientWith(new ScriptedFetch().holdUntilAborted()), method, controller.signal);

            controller.abort();

            const rejection = await FailureCapture.rejection(() => call);

            expect(rejection).toBe(controller.signal.reason);
            expect((rejection as Error).name).toBe("AbortError");
        });

        test("a time limit ends the call with the limit's own error", async () =>
        {
            const client = clientWith(new ScriptedFetch().holdUntilAborted());
            const rejection = await FailureCapture.rejection(async () => await client.get("/data/events", { signal: AbortSignal.timeout(5) }));

            expect((rejection as Error).name).toBe("TimeoutError");
        });

        test("a signal that aborted before the call ends it at once, with its reason", async () =>
        {
            const reason = new Error("the page moved on");
            const client = clientWith(new ScriptedFetch().holdUntilAborted());

            expect(await FailureCapture.rejection(async () => await client.get("/data/events", { signal: AbortSignal.abort(reason) }))).toBe(reason);
        });
    });

    describe("its defaults", () =>
    {
        let fetchSpy: ReturnType<typeof spyOn> | null = null;

        afterEach(() =>
        {
            fetchSpy?.mockRestore();
            fetchSpy = null;
        });

        test("with no fetch given, it calls the global fetch at each request, not one taken when it was made", async () =>
        {
            const client = new VoltisClient({ page: new FakeClientPage({ origin: ORIGIN }) });

            fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json({ late: true })) as unknown as typeof fetch);

            expect(await client.get<{ readonly late: boolean }>("/data/events")).toEqual({ ok: true, status: 200, data: { late: true } });
            expect(fetchSpy.mock.calls[0]?.[0]).toBe(`${ORIGIN}/data/events`);
        });
    });

    describe("the CSRF token an answer carries", () =>
    {
        test("a token an answer carries is the one the next request sends, in place of the page's meta tag's", async () =>
        {
            const scripted = answerJsonCarryingToken(new ScriptedFetch(), 200, { ok: true }, "token-from-answer").answerEmpty(204);
            const client = clientWith(scripted);

            await client.post("/action/events", {});
            await client.post("/action/events", {});

            expect(exchangeOf(scripted)).toEqual([
                ["POST", "/action/events", TOKEN],
                ["POST", "/action/events", "token-from-answer"],
            ]);
        });

        test("a GET's answer gives its token too, though a GET never sends one", async () =>
        {
            const scripted = answerJsonCarryingToken(new ScriptedFetch(), 200, [], "token-from-a-read").answerEmpty(204);
            const client = clientWith(scripted);

            await client.get("/data/events");
            await client.delete("/action/events/7");

            expect(exchangeOf(scripted)).toEqual([
                ["GET", "/data/events", null],
                ["DELETE", "/action/events/7", "token-from-a-read"],
            ]);
        });

        test("a page with no meta tag is given one in its head, holding the latest token, and the next post sends that token and is not refused", async () =>
        {
            // The page's own fetch() code reads the tag, so the tag must
            // hold the token the client holds, and only one tag is made.
            const scripted = answerJsonCarryingToken(new ScriptedFetch(), 200, { saved: 1 }, "first-token");

            answerJsonCarryingToken(scripted, 200, { saved: 2 }, "second-token");

            const page = new FakeClientPage({ origin: ORIGIN });
            const client = clientWithOptions(scripted, { page: page });

            await client.post("/action/events", {});

            const tagAfterFirstAnswer = page.csrfTokenInMetaTag;
            const secondAnswer = await client.post("/action/events", {});

            expect(tagAfterFirstAnswer).toBe("first-token");
            expect(secondAnswer.ok).toBe(true);
            expect(scripted.requests[1]?.headers["x-csrf-token"]).toBe("first-token");
            expect(page.createdTagNames).toEqual(["meta"]);
            expect(page.csrfTokenInMetaTag).toBe("second-token");
        });

        test("a page with no head is given no tag, and the token is still kept and sent", async () =>
        {
            const scripted = answerJsonCarryingToken(new ScriptedFetch(), 200, {}, "kept-without-a-tag").answerEmpty(204);
            const page = new FakeClientPage({ origin: ORIGIN, hasHead: false });
            const client = clientWithOptions(scripted, { page: page });

            await client.get("/data/events");
            await client.post("/action/events", {});

            expect(page.createdTagNames).toEqual([]);
            expect(page.csrfTokenInMetaTag).toBeNull();
            expect(scripted.latest.headers["x-csrf-token"]).toBe("kept-without-a-tag");
        });

        test("a redirect's answer gives its token before the call throws, so the next request sends it", async () =>
        {
            const scripted = new ScriptedFetch()
                .answerEmpty(303, { "Location": "/sign-in", "X-CSRF-Token": "token-from-a-redirect" })
                .answerEmpty(204);
            const client = clientWith(scripted);

            await FailureCapture.rejection(async () => await client.post("/action/events", {}), RedirectedRequestError);
            await client.post("/action/events", {});

            expect(scripted.latest.headers["x-csrf-token"]).toBe("token-from-a-redirect");
        });

        test("an empty X-CSRF-Token header is no token: the token held before is kept", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "" }).answerEmpty(204);
            const page = new FakeClientPage({ origin: ORIGIN, csrfToken: TOKEN });
            const client = clientWithOptions(scripted, { page: page });

            await client.post("/action/events", {});
            await client.post("/action/events", {});

            expect(scripted.latest.headers["x-csrf-token"]).toBe(TOKEN);
            expect(page.csrfTokenInMetaTag).toBe(TOKEN);
        });
    });

    describe("a request refused for its CSRF token", () =>
    {
        test("a page with no token has its first post refused once and sent once more with the refusal's token, and the call succeeds", async () =>
        {
            const scripted = answerTokenRefusal(new ScriptedFetch(), "token-from-the-refusal").answerJson(200, { saved: true });
            const answer = await clientWithOptions(scripted).post("/action/events", { title: "Launch" });

            expect(answer).toEqual({ ok: true, status: 200, data: { saved: true } });
            expect(exchangeOf(scripted)).toEqual([
                ["POST", "/action/events", null],
                ["POST", "/action/events", "token-from-the-refusal"],
            ]);
            expect(scripted.requests[1]?.body).toBe(scripted.requests[0]?.body ?? "");
        });

        test.each(TOKEN_SENDING_METHOD_NAMES)("%s() is sent once more after the refusal, with the token it carried", async (methodName) =>
        {
            const scripted = answerTokenRefusal(new ScriptedFetch(), "current-token").answerEmpty(204);

            await callWithSignal(clientWith(scripted), methodName, null);

            expect(scripted.requests.map((request) => request.headers["x-csrf-token"])).toEqual([TOKEN, "current-token"]);
        });

        test("a refusal whose answer carries no token is not sent again, and throws RequestFailedError with the 403", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(403, CSRF_REFUSAL_BODY);
            const page = new FakeClientPage({ origin: ORIGIN });
            const failure = await FailureCapture.rejection(async () => await clientWithOptions(scripted, { page: page }).post("/action/events", {}), RequestFailedError);

            expect([failure.status, failure.code, failure.body]).toEqual([403, "client-request-failed", CSRF_REFUSAL_BODY]);
            expect(scripted.requests).toHaveLength(1);
            expect(page.csrfTokenInMetaTag).toBeNull();
        });

        test("a second refusal is handed back as the request's failure, never sent a third time", async () =>
        {
            const scripted = answerTokenRefusal(answerTokenRefusal(new ScriptedFetch(), "first-current"), "second-current");
            const failure = await FailureCapture.rejection(async () => await clientWith(scripted).post("/action/events", {}), RequestFailedError);

            expect([failure.status, failure.body]).toEqual([403, CSRF_REFUSAL_BODY]);
            expect(scripted.requests.map((request) => request.headers["x-csrf-token"])).toEqual([TOKEN, "first-current"]);
        });

        test("a GET refused that way is never sent again, though the token its refusal carried is kept for the next request", async () =>
        {
            const scripted = answerTokenRefusal(new ScriptedFetch(), "token-from-a-refused-read").answerEmpty(204);
            const client = clientWith(scripted);
            const failure = await FailureCapture.rejection(async () => await client.get("/data/events"), RequestFailedError);

            await client.post("/action/events", {});

            expect(failure.status).toBe(403);
            expect(exchangeOf(scripted)).toEqual([
                ["GET", "/data/events", null],
                ["POST", "/action/events", "token-from-a-refused-read"],
            ]);
        });

        test.each([
            ["a 403 with another code", 403, (scripted: ScriptedFetch) => answerJsonCarryingToken(scripted, 403, { code: "impersonation_read_only" }, "t")],
            ["a 403 with no code", 403, (scripted: ScriptedFetch) => answerJsonCarryingToken(scripted, 403, { message: "403 Forbidden" }, "t")],
            ["a 403 whose body is not JSON", 403, (scripted: ScriptedFetch) => scripted.answerWith(() => new Response("csrf_token_mismatch", {
                status: 403,
                headers: { "Content-Type": "text/plain; charset=utf-8", "X-CSRF-Token": "t" },
            }))],
            ["a 403 whose JSON body is a list", 403, (scripted: ScriptedFetch) => answerJsonCarryingToken(scripted, 403, ["csrf_token_mismatch"], "t")],
            ["a 400 with the refusal's code", 400, (scripted: ScriptedFetch) => answerJsonCarryingToken(scripted, 400, CSRF_REFUSAL_BODY, "t")],
            ["a 419 with the refusal's code", 419, (scripted: ScriptedFetch) => answerJsonCarryingToken(scripted, 419, CSRF_REFUSAL_BODY, "t")],
        ])("%s that carries a token is some other refusal: sent once, and thrown with its status", async (_label, status, scriptAnswer) =>
        {
            const scripted = new ScriptedFetch();

            scriptAnswer(scripted);

            const failure = await FailureCapture.rejection(async () => await clientWith(scripted).post("/action/events", {}), RequestFailedError);

            expect(scripted.requests).toHaveLength(1);
            expect([failure.code, failure.status]).toEqual(["client-request-failed", status]);
        });

        test("with a held token refused as out of date, the refusal's token replaces it and the request is sent once more", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "first" });

            answerTokenRefusal(scripted, "second").answerJson(200, {});

            const answer = await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).post("/action/events", {});

            expect(answer.ok).toBe(true);
            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "first"],
                ["POST", "/action/events", "second"],
            ]);
        });

        test("with no csrfTokenPath, no token route is asked, and the refusal is sent again with its token", async () =>
        {
            const scripted = answerTokenRefusal(new ScriptedFetch(), "handed-over").answerJson(200, {});
            const answer = await clientWithOptions(scripted).post("/action/events", {});

            expect(answer.ok).toBe(true);
            expect(exchangeOf(scripted)).toEqual([
                ["POST", "/action/events", null],
                ["POST", "/action/events", "handed-over"],
            ]);
        });
    });

    describe("a 401: nobody is signed in", () =>
    {
        test("runs onUnauthenticated once, then throws UnauthenticatedError, a RequestFailedError with its own code, the 401, the body and the request named", async () =>
        {
            let timesTheOptionRan = 0;
            const scripted = new ScriptedFetch().answerJson(401, UNAUTHENTICATED_BODY);
            const client = clientWithOptions(scripted, {
                onUnauthenticated: () =>
                {
                    timesTheOptionRan += 1;
                },
            });
            const failure = await FailureCapture.rejection(async () => await client.get("/data/me"), UnauthenticatedError);

            expect(timesTheOptionRan).toBe(1);
            expect(failure).toBeInstanceOf(RequestFailedError);
            expect([failure.code, failure.status, failure.body]).toEqual(["client-unauthenticated", 401, UNAUTHENTICATED_BODY]);
            expect(failure.message).toBe("The server answered GET /data/me with 401: nobody is signed in.");
        });

        test("with no option it still throws UnauthenticatedError", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(401, UNAUTHENTICATED_BODY);

            await FailureCapture.rejection(async () => await clientWithOptions(scripted).post("/action/events", {}), UnauthenticatedError);
        });

        test("the option is awaited: the call rejects only once the promise it returned has settled", async () =>
        {
            const order: string[] = [];
            const optionStarted = Promise.withResolvers<void>();
            const optionReleased = Promise.withResolvers<void>();
            const client = clientWithOptions(new ScriptedFetch().answerJson(401, UNAUTHENTICATED_BODY), {
                onUnauthenticated: async () =>
                {
                    order.push("option started");
                    optionStarted.resolve();
                    await optionReleased.promise;
                    order.push("option finished");
                },
            });
            const call = FailureCapture.rejection(async () => await client.get("/data/me")).then((failure) =>
            {
                order.push("call rejected");

                return failure;
            });

            await optionStarted.promise;
            await yieldToQueuedWork();
            order.push("option released");
            optionReleased.resolve();

            expect(await call).toBeInstanceOf(UnauthenticatedError);
            expect(order).toEqual(["option started", "option released", "option finished", "call rejected"]);
        });

        test("when the option throws, its error is what the call rejects with", async () =>
        {
            const optionsOwnError = new Error("the application's sign-in page could not be shown");
            const client = clientWithOptions(new ScriptedFetch().answerJson(401, UNAUTHENTICATED_BODY), {
                onUnauthenticated: () =>
                {
                    throw optionsOwnError;
                },
            });

            expect(await FailureCapture.rejection(async () => await client.get("/data/me"))).toBe(optionsOwnError);
        });

        test.each(EVERY_METHOD_NAME)("from %s() it runs the option and throws", async (methodName) =>
        {
            const handlersRun: string[] = [];
            const client = new VoltisClient({
                fetch: new ScriptedFetch().answerJson(401, UNAUTHENTICATED_BODY).fetch,
                page: new FakeClientPage({ origin: ORIGIN, csrfToken: TOKEN }),
                onUnauthenticated: () =>
                {
                    handlersRun.push(methodName);
                },
            });

            await FailureCapture.rejection(async () => await callWithSignal(client, methodName, null), UnauthenticatedError);

            expect(handlersRun).toEqual([methodName]);
        });

        test("runs onUnauthenticated alone, never onEmailUnverified, as for a guest on a route that needs a verified address", async () =>
        {
            const handlersRun: string[] = [];
            const client = clientWithOptions(new ScriptedFetch().answerJson(401, UNAUTHENTICATED_BODY), {
                onUnauthenticated: () =>
                {
                    handlersRun.push("onUnauthenticated");
                },
                onEmailUnverified: () =>
                {
                    handlersRun.push("onEmailUnverified");
                },
            });

            await FailureCapture.rejection(async () => await client.get("/data/billing"), UnauthenticatedError);

            expect(handlersRun).toEqual(["onUnauthenticated"]);
        });

        test("a 401 to the request sent again after a refusal for its token runs the option once", async () =>
        {
            let timesTheOptionRan = 0;
            const scripted = answerTokenRefusal(new ScriptedFetch(), "current").answerJson(401, UNAUTHENTICATED_BODY);
            const client = clientWithOptions(scripted, {
                onUnauthenticated: () =>
                {
                    timesTheOptionRan += 1;
                },
            });

            await FailureCapture.rejection(async () => await client.post("/action/events", {}), UnauthenticatedError);

            expect(scripted.requests).toHaveLength(2);
            expect(timesTheOptionRan).toBe(1);
        });

        test("an option that forgets the token, as one that shows the sign-in page does, has the next request ask csrfTokenPath for a new one", async () =>
        {
            const scripted = new ScriptedFetch()
                .answerJson(401, UNAUTHENTICATED_BODY)
                .answerEmpty(204, { "X-CSRF-Token": "token-of-the-new-session" })
                .answerJson(200, {});
            const page = new FakeClientPage({ origin: ORIGIN, csrfToken: "token-of-the-ended-session" });
            const client: VoltisClient = new VoltisClient({
                fetch: scripted.fetch,
                page: page,
                csrfTokenPath: TOKEN_PATH,
                onUnauthenticated: () => client.forgetCsrfToken(),
            });

            await FailureCapture.rejection(async () => await client.post("/action/events", {}), UnauthenticatedError);
            await client.post("/action/events", {});

            expect(exchangeOf(scripted)).toEqual([
                ["POST", "/action/events", "token-of-the-ended-session"],
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "token-of-the-new-session"],
            ]);
        });
    });

    describe("a 403 whose code is email_unverified: the signed-in user's address is not verified", () =>
    {
        test("with no option the call still throws EmailUnverifiedError, a RequestFailedError with its own code, the 403, the body and the request named", async () =>
        {
            const failure = await FailureCapture.rejection(
                async () => await clientWithOptions(new ScriptedFetch().answerJson(403, EMAIL_UNVERIFIED_BODY)).get("/data/billing"),
                EmailUnverifiedError
            );

            expect(failure).toBeInstanceOf(RequestFailedError);
            expect([failure.code, failure.status, failure.body]).toEqual(["client-email-unverified", 403, EMAIL_UNVERIFIED_BODY]);
            expect(failure.message).toBe("The server answered GET /data/billing with 403: the signed-in user's email address is not verified.");
        });

        test("the option is run once and awaited: the call rejects only once the promise it returned has settled", async () =>
        {
            const order: string[] = [];
            const optionStarted = Promise.withResolvers<void>();
            const optionReleased = Promise.withResolvers<void>();
            const scripted = new ScriptedFetch().answerJson(403, EMAIL_UNVERIFIED_BODY);
            const client = clientWithOptions(scripted, {
                onEmailUnverified: async () =>
                {
                    order.push("option started");
                    optionStarted.resolve();
                    await optionReleased.promise;
                    order.push("option finished");
                },
            });
            const call = FailureCapture.rejection(async () => await client.get("/data/billing")).then((failure) =>
            {
                order.push("call rejected");

                return failure;
            });

            await optionStarted.promise;
            await yieldToQueuedWork();
            order.push("option released");
            optionReleased.resolve();

            expect(await call).toBeInstanceOf(EmailUnverifiedError);
            expect(order).toEqual(["option started", "option released", "option finished", "call rejected"]);
            expect(scripted.requests).toHaveLength(1);
        });

        test("when the option throws, its error is what the call rejects with", async () =>
        {
            const optionsOwnError = new Error("the verify page could not be shown");
            const client = clientWithOptions(new ScriptedFetch().answerJson(403, EMAIL_UNVERIFIED_BODY), {
                onEmailUnverified: () =>
                {
                    throw optionsOwnError;
                },
            });

            expect(await FailureCapture.rejection(async () => await client.get("/data/billing"))).toBe(optionsOwnError);
        });

        test.each(EVERY_METHOD_NAME)("from %s() it runs the option and throws", async (methodName) =>
        {
            const handlersRun: string[] = [];
            const client = new VoltisClient({
                fetch: new ScriptedFetch().answerJson(403, EMAIL_UNVERIFIED_BODY).fetch,
                page: new FakeClientPage({ origin: ORIGIN, csrfToken: TOKEN }),
                onEmailUnverified: () =>
                {
                    handlersRun.push(methodName);
                },
            });

            await FailureCapture.rejection(async () => await callWithSignal(client, methodName, null), EmailUnverifiedError);

            expect(handlersRun).toEqual([methodName]);
        });

        test("a request refused for its CSRF token is sent once more, and the second answer is the one judged: the option runs once", async () =>
        {
            let timesTheOptionRan = 0;
            const scripted = answerTokenRefusal(new ScriptedFetch(), "the-current-token").answerJson(403, EMAIL_UNVERIFIED_BODY);
            const client = clientWithOptions(scripted, {
                onEmailUnverified: () =>
                {
                    timesTheOptionRan += 1;
                },
            });

            await FailureCapture.rejection(async () => await client.post("/action/billing", { tier: "pro" }), EmailUnverifiedError);

            expect(timesTheOptionRan).toBe(1);
            expect(scripted.requests.map((request): string | null => request.headers["x-csrf-token"] ?? null)).toEqual([null, "the-current-token"]);
        });

        test.each([
            ["a 403 with another code", (scripted: ScriptedFetch) => scripted.answerJson(403, { code: "impersonation_read_only" })],
            ["a 403 with no code", (scripted: ScriptedFetch) => scripted.answerJson(403, { message: "403 Forbidden" })],
            ["a 403 whose body is not JSON", (scripted: ScriptedFetch) => scripted.answerText(403, "email_unverified", "text/plain; charset=utf-8")],
            ["a 403 whose JSON body is a list", (scripted: ScriptedFetch) => scripted.answerJson(403, ["email_unverified"])],
            ["a 403 whose code is in another letter case", (scripted: ScriptedFetch) => scripted.answerJson(403, { code: "EMAIL_UNVERIFIED" })],
            ["a 400 with the code", (scripted: ScriptedFetch) => scripted.answerJson(400, EMAIL_UNVERIFIED_BODY)],
            ["a 500 with the code", (scripted: ScriptedFetch) => scripted.answerJson(500, EMAIL_UNVERIFIED_BODY)],
        ])("%s is left alone: a plain RequestFailedError, and the option does not run", async (_label, scriptAnswer) =>
        {
            let timesTheOptionRan = 0;
            const scripted = new ScriptedFetch();

            scriptAnswer(scripted);

            const client = clientWithOptions(scripted, {
                onEmailUnverified: () =>
                {
                    timesTheOptionRan += 1;
                },
            });
            const failure = await FailureCapture.rejection(async () => await client.get("/data/billing"), RequestFailedError);

            expect(failure).not.toBeInstanceOf(EmailUnverifiedError);
            expect(failure.code).toBe("client-request-failed");
            expect(timesTheOptionRan).toBe(0);
        });

        test.each([
            ["a verified user's answer", { tier: "pro" }],
            ["a 200 whose body happens to hold the code", EMAIL_UNVERIFIED_BODY],
        ])("%s is an answer like any other, and the option does not run", async (_label, body) =>
        {
            let timesTheOptionRan = 0;
            const client = clientWithOptions(new ScriptedFetch().answerJson(200, body), {
                onEmailUnverified: () =>
                {
                    timesTheOptionRan += 1;
                },
            });

            expect(await client.get("/data/billing")).toEqual({ ok: true, status: 200, data: body });
            expect(timesTheOptionRan).toBe(0);
        });
    });

    describe("csrfTokenPath: asking the application for the token first", () =>
    {
        test("a POST with no token held asks the token route first, with a GET that carries no token of its own", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "token-from-the-route" }).answerJson(200, {});

            await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).post("/action/events", {});

            expect(scripted.requests[0]).toMatchObject({ address: `${ORIGIN}${TOKEN_PATH}`, method: "GET", credentials: "same-origin", redirect: "manual" });
            expect(Object.keys(scripted.requests[0]?.headers ?? {})).not.toContain("x-csrf-token");
        });

        test("the POST then goes with the token the route gave and is not refused: two requests in all", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "token-from-the-route" }).answerJson(200, { saved: true });
            const answer = await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).post("/action/events", {});

            expect(answer).toEqual({ ok: true, status: 200, data: { saved: true } });
            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "token-from-the-route"],
            ]);
        });

        test("the token the route gave is written into the page's meta tag", async () =>
        {
            const page = new FakeClientPage({ origin: ORIGIN });
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "token-from-the-route" }).answerJson(200, {});

            await clientWithOptions(scripted, { page: page, csrfTokenPath: TOKEN_PATH }).post("/action/events", {});

            expect(page.csrfTokenInMetaTag).toBe("token-from-the-route");
        });

        test("a second POST sends the held token and asks the route nothing", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "held" }).answerJson(200, {}).answerJson(200, {});
            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });

            await client.post("/action/events", {});
            await client.post("/action/events/7/archive", {});

            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "held"],
                ["POST", "/action/events/7/archive", "held"],
            ]);
        });

        test("a page whose meta tag holds a token sends it, and asks the route nothing", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(200, {});

            await clientWithOptions(scripted, { page: new FakeClientPage({ origin: ORIGIN, csrfToken: "tag-token" }), csrfTokenPath: TOKEN_PATH }).post("/action/events", {});

            expect(exchangeOf(scripted)).toEqual([["POST", "/action/events", "tag-token"]]);
        });

        test("a GET with no token held sends one request and asks the route nothing", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(200, []);

            await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).get("/data/events");

            expect(exchangeOf(scripted)).toEqual([["GET", "/data/events", null]]);
        });

        test.each(["delete", "put", "patch"] as const)("%s() with no token held asks the route first", async (methodName) =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "token-for-the-method" }).answerJson(200, {});

            await callWithSignal(clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }), methodName, null);

            expect(exchangeOf(scripted).map(([method, path, token]) => [method, path === TOKEN_PATH, token])).toEqual([
                ["GET", true, null],
                [methodName.toUpperCase(), false, "token-for-the-method"],
            ]);
        });

        test("a 500 from the route throws CsrfTokenUnavailableError, a RequestFailedError with its own code and the route's status and body, naming the route and the request not sent", async () =>
        {
            const routeBody = { code: "internal_server_error", message: "500 Server Error" };
            const scripted = new ScriptedFetch().answerJson(500, routeBody);
            const failure = await FailureCapture.rejection(
                async () => await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).post("/action/events", {}),
                CsrfTokenUnavailableError
            );

            expect(failure).toBeInstanceOf(RequestFailedError);
            expect([failure.code, failure.status, failure.body]).toEqual(["client-csrf-token-unavailable", 500, routeBody]);
            expect(failure.message).toBe(`The server answered GET ${TOKEN_PATH} with 500 when asked for a CSRF token, so POST /action/events was not sent.`);
        });

        test("when the route answers outside 2xx, the request the token was for is never sent", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(503, {});

            await FailureCapture.rejection(async () => await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).post("/action/events", {}), CsrfTokenUnavailableError);

            expect(exchangeOf(scripted)).toEqual([["GET", TOKEN_PATH, null]]);
        });

        test("a network failure on the token route rejects with fetch's own error, and the request is not sent", async () =>
        {
            const networkFailure = new TypeError("Failed to fetch");
            const scripted = new ScriptedFetch().failWith(networkFailure);

            expect(await FailureCapture.rejection(async () => await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).post("/action/events", {}))).toBe(networkFailure);
            expect(scripted.requests).toHaveLength(1);
        });

        test("after a failed ask, the next request asks again and goes through", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(503, {}).answerEmpty(204, { "X-CSRF-Token": "second-ask" }).answerJson(200, {});
            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });

            await FailureCapture.rejection(async () => await client.post("/action/events", {}), CsrfTokenUnavailableError);
            await client.post("/action/events", {});

            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "second-ask"],
            ]);
        });

        test("a 2xx from the route that carries no token leaves the request to be sent with none, for the server to judge", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204).answerJson(200, {});
            const answer = await clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH }).post("/action/events", {});

            expect(answer.ok).toBe(true);
            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", null],
            ]);
        });

        test("three requests started at once ask the route once, and all three carry the one token", async () =>
        {
            const scripted = new ScriptedFetch()
                .answerEmpty(204, { "X-CSRF-Token": "the-shared-token" })
                .answerJson(200, { n: 1 })
                .answerJson(200, { n: 2 })
                .answerJson(200, { n: 3 });
            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });

            const settlements = await Promise.allSettled([
                client.post("/action/a", {}),
                client.post("/action/b", {}),
                client.patch("/action/c", {}),
            ]);

            expect(settlements.map((settlement) => settlement.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
            expect(scripted.requests.filter((request) => request.address.endsWith(TOKEN_PATH))).toHaveLength(1);
            expect(scripted.requests.filter((request) => request.method !== "GET").map((request) => request.headers["x-csrf-token"]))
                .toEqual(["the-shared-token", "the-shared-token", "the-shared-token"]);
        });

        test("a caller that aborts while the token is being asked for rejects with its signal's reason and is never sent, and the other caller is sent with the token", async () =>
        {
            const scripted = new ScriptedFetch();
            const heldTokenAnswer = answerWithBodyHeldBack(scripted, 200, { "X-CSRF-Token": "token-for-the-patient-caller" });

            scripted.answerJson(200, { kept: true });

            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });
            const controller = new AbortController();
            const abortReason = new Error("the caller gave up");
            const abandoned = FailureCapture.rejection(async () => await client.post("/action/abandoned", {}, { signal: controller.signal }));
            const kept = client.post("/action/kept", {});

            controller.abort(abortReason);

            expect(await abandoned).toBe(abortReason);

            heldTokenAnswer.finish();

            expect(await kept).toEqual({ ok: true, status: 200, data: { kept: true } });
            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/kept", "token-for-the-patient-caller"],
            ]);
        });

        test("a signal already aborted rejects with its reason before anything is sent", async () =>
        {
            const abortReason = new Error("the page moved on");
            const scripted = new ScriptedFetch();
            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });

            expect(await FailureCapture.rejection(async () => await client.post("/action/events", {}, { signal: AbortSignal.abort(abortReason) }))).toBe(abortReason);
            expect(scripted.requests).toEqual([]);
        });

        test("a csrfTokenPath on another origin is refused with nothing sent, and refused the same way again, so no ask is left cached", async () =>
        {
            const scripted = new ScriptedFetch();
            const client = clientWithOptions(scripted, { csrfTokenPath: "https://elsewhere.example/data/csrf-token" });

            const first = await FailureCapture.rejection(async () => await client.post("/action/events", {}), CrossOriginRequestError);
            const second = await FailureCapture.rejection(async () => await client.post("/action/events", {}), CrossOriginRequestError);

            expect([first.code, second.code]).toEqual(["client-cross-origin-request", "client-cross-origin-request"]);
            expect(second).not.toBe(first);
            expect(scripted.requests).toEqual([]);
        });
    });

    describe("forgetCsrfToken()", () =>
    {
        test("empties the page's meta tag", () =>
        {
            const page = new FakeClientPage({ origin: ORIGIN, csrfToken: "token-of-the-ended-session" });

            clientWithOptions(new ScriptedFetch(), { page: page, csrfTokenPath: TOKEN_PATH }).forgetCsrfToken();

            expect(page.csrfTokenInMetaTag).toBe("");
        });

        test("after it, the next POST asks the route for a new token and sends it, not the meta tag's old one", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204, { "X-CSRF-Token": "new-token" }).answerJson(200, {});
            const client = clientWithOptions(scripted, { page: new FakeClientPage({ origin: ORIGIN, csrfToken: "old-token" }), csrfTokenPath: TOKEN_PATH });

            client.forgetCsrfToken();
            await client.post("/action/events", {});

            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "new-token"],
            ]);
        });

        test("a token kept from an answer and then forgotten, as after a sign-out, is not sent again: the route is asked", async () =>
        {
            const scripted = new ScriptedFetch()
                .answerEmpty(204, { "X-CSRF-Token": "before-sign-out" })
                .answerJson(200, {})
                .answerEmpty(204, { "X-CSRF-Token": "after-sign-out" })
                .answerJson(200, {});
            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });

            await client.post("/action/sign-out", {});
            client.forgetCsrfToken();
            await client.post("/action/events", {});

            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/sign-out", "before-sign-out"],
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "after-sign-out"],
            ]);
        });

        test("works with no csrfTokenPath and no meta tag: no tag is made, and the next request goes with no token", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(200, {});
            const page = new FakeClientPage({ origin: ORIGIN });
            const client = clientWithOptions(scripted, { page: page });

            client.forgetCsrfToken();
            await client.post("/action/events", {});

            expect(page.createdTagNames).toEqual([]);
            expect(exchangeOf(scripted)).toEqual([["POST", "/action/events", null]]);
        });
    });

    describe("the time limit", () =>
    {
        let recorder: TimerRecorder | null = null;

        /** Records every timer armed from here on, arming those asked for with a delay in `shortened` for a millisecond, so a case sees a limit pass without waiting it out. */
        function recordTimers(...shortened: readonly number[]): TimerRecorder
        {
            recorder = TimerRecorder.install({ shortenedDelays: new Map(shortened.map((delayMs) => [delayMs, 1])) });

            return recorder;
        }

        afterEach(() =>
        {
            recorder?.restore();
            recorder = null;
        });

        test("a client given no timeoutMs starts a thirty-second limit for a call", async () =>
        {
            const timers = recordTimers();

            await clientWith(new ScriptedFetch().answerEmpty(204)).get("/data/events");

            expect(timers.timersArmed().map((timer) => timer.requestedDelayMs)).toEqual([30_000]);
        });

        test("the limit's timer is cleared once the answer has been read, so nothing of the call is left armed", async () =>
        {
            const timers = recordTimers();

            await clientWith(new ScriptedFetch().answerJson(200, { ok: true })).get("/data/events");

            expect(timers.timersArmedFor(30_000).map((timer) => [timer.isCleared(), timer.hasFired()])).toEqual([[true, false]]);
        });

        test.each([
            ["a 200", (scripted: ScriptedFetch) => scripted.answerJson(200, {})],
            ["a 500", (scripted: ScriptedFetch) => scripted.answerJson(500, {})],
            ["a send that failed", (scripted: ScriptedFetch) => scripted.failWith(new TypeError("Failed to fetch"))],
        ])("however a call ends, after %s no limit timer is left and every listener added to the caller's signal is removed", async (_label, scriptAnswer) =>
        {
            const timers = recordTimers();
            const scripted = new ScriptedFetch();
            const callerSignal = new AbortController().signal;
            const addListener = spyOn(callerSignal, "addEventListener");
            const removeListener = spyOn(callerSignal, "removeEventListener");

            scriptAnswer(scripted);
            await Promise.allSettled([clientWith(scripted).get("/data/events", { signal: callerSignal })]);

            expect(timers.timersArmedFor(30_000).map((timer) => timer.isCleared())).toEqual([true]);
            expect(addListener.mock.calls.length).toBe(1);
            expect(removeListener.mock.calls.map((call) => call[1])).toEqual(addListener.mock.calls.map((call) => call[1]));
        });

        test("the request is sent with a signal of the call's own, which the caller's signal ends with its reason", async () =>
        {
            recordTimers();

            const scripted = new ScriptedFetch().holdUntilAborted();
            const controller = new AbortController();
            const abortReason = new Error("the page moved on");
            const call = FailureCapture.rejection(async () => await clientWith(scripted).get("/data/events", { signal: controller.signal }));

            controller.abort(abortReason);

            expect(await call).toBe(abortReason);
            expect(scripted.latest.signal).not.toBeNull();
            expect(scripted.latest.signal).not.toBe(controller.signal);
            expect(scripted.latest.signal?.reason).toBe(abortReason);
        });

        test("a request the server never answers rejects with RequestTimedOutError, a ClientError with its own code, naming the call and its limit", async () =>
        {
            recordTimers(60);

            const client = clientWithOptions(new ScriptedFetch().holdUntilAborted(), { page: new FakeClientPage({ origin: ORIGIN, csrfToken: TOKEN }), timeoutMs: 60 });
            const failure = await FailureCapture.rejection(async () => await client.post("/action/events", { title: "Launch" }), RequestTimedOutError);

            expect(failure).toBeInstanceOf(ClientError);
            expect([failure.code, failure.method, failure.path, failure.timeoutMs]).toEqual(["client-request-timed-out", "POST", "/action/events", 60]);
        });

        test("its message says the server may still carry the request out", async () =>
        {
            recordTimers(60);

            const client = clientWithOptions(new ScriptedFetch().holdUntilAborted(), { timeoutMs: 60 });
            const failure = await FailureCapture.rejection(async () => await client.get("/data/events"), RequestTimedOutError);

            expect(failure.message).toBe("The server did not answer GET /data/events within 60 ms, so the client stopped waiting. The server may still carry the request out.");
        });

        test("it ends when the limit's timer fires, and the request was sent with the signal that aborted", async () =>
        {
            const timers = recordTimers(60);
            const scripted = new ScriptedFetch().holdUntilAborted();
            const failure = await FailureCapture.rejection(async () => await clientWithOptions(scripted, { timeoutMs: 60 }).get("/data/events"), RequestTimedOutError);

            expect(timers.timersArmedFor(60).map((timer) => timer.hasFired())).toEqual([true]);
            expect(scripted.latest.signal?.aborted).toBe(true);
            expect(scripted.latest.signal?.reason).toBe(failure);
        });

        test("a call's longer timeoutMs replaces the client's, and the error names the call's limit", async () =>
        {
            const timers = recordTimers(300);
            const client = clientWithOptions(new ScriptedFetch().holdUntilAborted(), { timeoutMs: 60 });
            const failure = await FailureCapture.rejection(async () => await client.get("/data/events", { timeoutMs: 300 }), RequestTimedOutError);

            expect(failure.timeoutMs).toBe(300);
            expect(timers.timersArmed().map((timer) => timer.requestedDelayMs)).toEqual([300]);
        });

        test("a call's shorter timeoutMs replaces the client's, whose own limit is never started for that call", async () =>
        {
            const timers = recordTimers(60);
            const client = clientWithOptions(new ScriptedFetch().holdUntilAborted(), { timeoutMs: 4_321 });
            const failure = await FailureCapture.rejection(async () => await client.get("/data/events", { timeoutMs: 60 }), RequestTimedOutError);

            expect(failure.timeoutMs).toBe(60);
            expect(timers.timersArmedFor(4_321)).toEqual([]);
        });

        test("a call's timeoutMs of null starts no limit at all, so it waits past the client's until its own signal ends it", async () =>
        {
            const timers = recordTimers(60);
            const scripted = new ScriptedFetch().holdUntilAborted();
            const controller = new AbortController();
            const abortReason = new Error("the page moved on");
            let hasSettled = false;
            const call = FailureCapture.rejection(async () => await clientWithOptions(scripted, { timeoutMs: 60 }).get("/data/events", { timeoutMs: null, signal: controller.signal }))
                .finally(() =>
                {
                    hasSettled = true;
                });

            await yieldToQueuedWork();

            expect(hasSettled).toBe(false);
            expect(timers.timersArmed()).toEqual([]);

            controller.abort(abortReason);

            expect(await call).toBe(abortReason);
            expect(scripted.latest.signal).toBe(controller.signal);
        });

        test("aborting the caller's signal ends the call with that reason, not a timeout, and clears the limit's timer", async () =>
        {
            const timers = recordTimers();
            const controller = new AbortController();
            const abortReason = new Error("cancelled by the page");
            const call = FailureCapture.rejection(async () => await clientWithOptions(new ScriptedFetch().holdUntilAborted(), { timeoutMs: 1_000 }).get("/data/events", { signal: controller.signal }));

            controller.abort(abortReason);

            expect(await call).toBe(abortReason);
            expect(timers.timersArmedFor(1_000).map((timer) => [timer.isCleared(), timer.hasFired()])).toEqual([[true, false]]);
        });

        test("a caller's signal that aborted before the call ends it at once, with its reason, and no limit timer is left", async () =>
        {
            const timers = recordTimers();
            const abortReason = new Error("already gone");
            const client = clientWithOptions(new ScriptedFetch().holdUntilAborted(), { timeoutMs: 1_000 });

            expect(await FailureCapture.rejection(async () => await client.get("/data/events", { signal: AbortSignal.abort(abortReason) }))).toBe(abortReason);
            expect(timers.timersArmedFor(1_000)).toEqual([]);
        });

        test.each([
            ["onUnauthenticated", 401, UNAUTHENTICATED_BODY, UnauthenticatedError],
            ["onEmailUnverified", 403, EMAIL_UNVERIFIED_BODY, EmailUnverifiedError],
        ] as const)("%s runs once the limit is over: its timer is already cleared, and the call ends with the handler's error, never a timeout", async (handlerName, status, body, expectedError) =>
        {
            const timers = recordTimers(60);
            const limitWhileHandlerRan: (readonly [boolean, boolean])[] = [];
            const recordTheLimitAsTheHandlerRuns = (): void =>
            {
                limitWhileHandlerRan.push(...timers.timersArmedFor(60).map((timer) => [timer.isCleared(), timer.hasFired()] as const));
            };
            const client = clientWithOptions(
                new ScriptedFetch().answerJson(status, body),
                handlerName === "onUnauthenticated"
                    ? { timeoutMs: 60, onUnauthenticated: recordTheLimitAsTheHandlerRuns }
                    : { timeoutMs: 60, onEmailUnverified: recordTheLimitAsTheHandlerRuns }
            );

            await FailureCapture.rejection(async () => await client.get("/data/billing"), expectedError);

            expect(limitWhileHandlerRan).toEqual([[true, false]]);
        });

        test("a second send after a refusal for the token is within the call's one limit: both go with the call's signal, and the one timer ends the call", async () =>
        {
            const timers = recordTimers(60);
            const scripted = answerTokenRefusal(new ScriptedFetch(), "fresh").holdUntilAborted();
            const failure = await FailureCapture.rejection(async () => await clientWithOptions(scripted, { timeoutMs: 60 }).post("/action/events", {}), RequestTimedOutError);

            expect([failure.method, failure.timeoutMs]).toEqual(["POST", 60]);
            expect(timers.timersArmedFor(60)).toHaveLength(1);
            expect(scripted.requests).toHaveLength(2);
            expect(scripted.requests[1]?.signal).toBe(scripted.requests[0]?.signal ?? null);
        });

        test.each([
            ["0", 0],
            ["a negative zero", -0],
            ["a negative", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["an infinity", Number.POSITIVE_INFINITY],
            ["a negative infinity", Number.NEGATIVE_INFINITY],
            ["2^31, one past what a browser's timer holds", 2_147_483_648],
            ["1e21", 1e21],
            ["text of digits", "30000"],
            ["a boolean", true],
        ])("the client refuses %s as timeoutMs with a RangeError that names the domain and what it was given", (_label, value) =>
        {
            const refusal = FailureCapture.thrown(() => new VoltisClient({ page: new FakeClientPage({ origin: ORIGIN }), timeoutMs: value as number }), RangeError);

            expect(refusal.message).toContain("from 1 to 2147483647, or null to wait with no limit");
            expect(refusal.message).toEndWith(`and was given ${String(value)}.`);
        });

        test.each([
            ["1, the shortest", 1],
            ["2^31 - 1, the longest a browser's timer holds", 2_147_483_647],
        ])("the client takes %s, and a call's limit is armed with it", async (_label, value) =>
        {
            const timers = recordTimers();

            await clientWithOptions(new ScriptedFetch().answerEmpty(204), { timeoutMs: value }).get("/data/events");

            expect(timers.timersArmed().map((timer) => timer.requestedDelayMs)).toEqual([value]);
        });

        test("the client takes null, and a call then starts no limit", async () =>
        {
            const timers = recordTimers();

            await clientWithOptions(new ScriptedFetch().answerEmpty(204), { timeoutMs: null }).get("/data/events");

            expect(timers.timersArmed()).toEqual([]);
        });

        test.each([
            ["0", 0],
            ["a negative", -5],
            ["a fraction", 0.5],
            ["NaN", Number.NaN],
            ["2^31", 2_147_483_648],
            ["text of digits", "60"],
        ])("a call's timeoutMs of %s rejects with a RangeError, and nothing is sent", async (_label, value) =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204);
            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });
            const refusal = await FailureCapture.rejection(async () => await client.post("/action/events", {}, { timeoutMs: value as number }), RangeError);

            expect(refusal.message).toEndWith(`and was given ${String(value)}.`);
            expect(scripted.requests).toEqual([]);
        });

        test("the request for a token ends at the client's own limit, before the call's longer one, and the error names the token request", async () =>
        {
            const timers = recordTimers(300);
            const scripted = new ScriptedFetch().holdUntilAborted();
            const client = clientWithOptions(scripted, { timeoutMs: 300, csrfTokenPath: TOKEN_PATH });
            const failure = await FailureCapture.rejection(async () => await client.post("/action/events", {}, { timeoutMs: 1_000 }), RequestTimedOutError);

            expect([failure.method, failure.path, failure.timeoutMs]).toEqual(["GET", TOKEN_PATH, 300]);
            expect(timers.timersArmedFor(1_000).map((timer) => [timer.isCleared(), timer.hasFired()])).toEqual([[true, false]]);
            expect(exchangeOf(scripted)).toEqual([["GET", TOKEN_PATH, null]]);
        });

        test("after a token request that timed out, the next call asks for a token again, and does not wait on the request that ended", async () =>
        {
            const shortenedTimers = recordTimers(300);
            const scripted = new ScriptedFetch()
                .holdUntilAborted()
                .answerEmpty(204, { "X-CSRF-Token": "second-ask" })
                .answerJson(200, {});
            const client = clientWithOptions(scripted, { timeoutMs: 300, csrfTokenPath: TOKEN_PATH });
            const firstFailure = await FailureCapture.rejection(async () => await client.post("/action/events", {}, { timeoutMs: 1_000 }), RequestTimedOutError);

            // The second call's limits are armed in full, so only the
            // first token request, armed short above, can time out.
            shortenedTimers.restore();
            recorder = null;

            expect(firstFailure.path).toBe(TOKEN_PATH);
            expect(await client.post("/action/events", {})).toEqual({ ok: true, status: 200, data: {} });
            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/events", "second-ask"],
            ]);
        });

        test("a call with a short limit times out on its own while the token request is on its way, and the other call is sent with that one request's token", async () =>
        {
            recordTimers(60);

            const scripted = new ScriptedFetch();
            const heldTokenAnswer = answerWithBodyHeldBack(scripted, 200, { "X-CSRF-Token": "the-one-token" });

            scripted.answerJson(200, { sent: true });

            const client = clientWithOptions(scripted, { csrfTokenPath: TOKEN_PATH });
            const impatient = FailureCapture.rejection(async () => await client.post("/action/a", {}, { timeoutMs: 60 }), RequestTimedOutError);
            const patient = client.post("/action/b", {});
            const impatientFailure = await impatient;

            heldTokenAnswer.finish();

            expect([impatientFailure.method, impatientFailure.path, impatientFailure.timeoutMs]).toEqual(["POST", "/action/a", 60]);
            expect(await patient).toEqual({ ok: true, status: 200, data: { sent: true } });
            expect(exchangeOf(scripted)).toEqual([
                ["GET", TOKEN_PATH, null],
                ["POST", "/action/b", "the-one-token"],
            ]);
        });
    });

    test("a refused address throws before anything is sent", async () =>
    {
        const scripted = new ScriptedFetch();

        await FailureCapture.rejection(async () => await clientWith(scripted).get("https://elsewhere.example/"), CrossOriginRequestError);

        expect(scripted.requests).toEqual([]);
    });
});
