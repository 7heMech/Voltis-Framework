import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { CrossOriginRequestError } from "@voltis/modules/Client/Errors/CrossOriginRequestError";
import { RedirectedRequestError } from "@voltis/modules/Client/Errors/RedirectedRequestError";
import { RequestFailedError } from "@voltis/modules/Client/Errors/RequestFailedError";
import { ValidationFailedError } from "@voltis/modules/Client/Errors/ValidationFailedError";
import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeClientPage } from "@voltis/modules/Testing/Internal/Client/FakeClientPage";
import { ScriptedFetch } from "@voltis/modules/Testing/Internal/Client/ScriptedFetch";

/**
 * What the browser client sends and what it makes of each answer. A
 * page's scripts call the application they were loaded from, with JSON
 * both ways, the session's cookie, and on every method but `GET` the
 * CSRF token from the page's meta tag. A form that needs correcting is
 * an outcome, returned as a `Result`; every other failure is thrown,
 * with what the server sent; and a redirect is never followed, so the
 * token never goes anywhere else.
 */

const ORIGIN = "https://app.example.com";
const TOKEN = "csrf-token-value";

type InputMethod = "post" | "put" | "patch";

function clientWith(scripted: ScriptedFetch, csrfToken: string | null = TOKEN): VoltisClient
{
    return new VoltisClient({ fetch: scripted.fetch, page: new FakeClientPage({ origin: ORIGIN, csrfToken: csrfToken }) });
}

/** Calls `method` on `client` with `input`, as a page's script does. */
async function callWithInput(client: VoltisClient, method: InputMethod, path: string, input?: object): Promise<unknown>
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
        test("gives its status and its body, parsed, as status and data", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(200, [{ id: 1, title: "Launch" }]);

            expect(await clientWith(scripted).get<readonly { readonly id: number; readonly title: string }[]>("/data/events")).toEqual({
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

            expect(answer).toEqual({ status: status, data: { done: true } });
        });

        test("with no body has undefined as its data, and a JSON null has null", async () =>
        {
            const scripted = new ScriptedFetch().answerEmpty(204).answerJson(200, null);
            const client = clientWith(scripted);

            expect(await client.get("/data/nothing")).toEqual({ status: 204, data: undefined });
            expect(await client.get("/data/null")).toEqual({ status: 200, data: null });
        });

        test.each([
            ["post", 201],
            ["put", 200],
            ["patch", 202],
        ] as const)("from %s() is an ok Result holding the answer's status, %d, and its parsed body", async (method, status) =>
        {
            const scripted = new ScriptedFetch().answerJson(status, { id: 9 });
            const result = await callWithInput(clientWith(scripted), method, "/action/events", { title: "Launch" }) as Awaited<ReturnType<VoltisClient["post"]>>;

            expect(result.ok).toBe(true);
            expect(result.ok ? result.value : null).toEqual({ status: status, data: { id: 9 } });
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
        test.each(["post", "put", "patch"] as const)("%s() returns it as an error Result, with the server's message and each field's messages", async (method) =>
        {
            const scripted = new ScriptedFetch().answerJson(422, {
                message: "The title is required.",
                errors: { "title": ["The title is required."], "tags.0": ["The tag is too long.", "The tag is taken."] },
            });
            const result = await callWithInput(clientWith(scripted), method, "/action/events", {}) as Awaited<ReturnType<VoltisClient["post"]>>;

            expect(result.ok).toBe(false);

            const failure = result.ok ? null : result.error;

            expect(failure).toBeInstanceOf(ValidationFailedError);
            expect(failure?.message).toBe("The title is required.");
            expect(failure?.code).toBe("client-validation-failed");
            expect({ ...failure?.fields }).toEqual({ "title": ["The title is required."], "tags.0": ["The tag is too long.", "The tag is taken."] });
        });

        test("the 422 the framework's JSON envelope starts the message with is left out, and is the error's status", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(422, { message: "422 The title is required.", errors: { title: ["The title is required."] } });
            const result = await clientWith(scripted).post("/action/events", {});
            const failure = result.ok ? null : result.error;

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
            const result = await clientWith(scripted).post("/action/events", {});

            expect(result.ok ? null : result.error.message).toBe(sentMessage);
        });

        test("with no message of its own is given a plain one", async () =>
        {
            const scripted = new ScriptedFetch().answerJson(422, { errors: { title: ["Required."] } });
            const result = await clientWith(scripted).post("/action/events", {});

            expect(result.ok ? null : result.error.message).toBe("The input was not valid.");
        });

        test("its fields are frozen, have no prototype, and a field named like a property every object has is only a field", async () =>
        {
            const scripted = new ScriptedFetch().answerWith(() => new Response(
                "{\"errors\":{\"__proto__\":[\"Bad.\"],\"constructor\":[\"Also bad.\"],\"title\":[\"Required.\"]}}",
                { status: 422, headers: { "Content-Type": "application/json" } }
            ));
            const result = await clientWith(scripted).post("/action/events", {});
            const fields: Readonly<Record<string, readonly string[] | undefined>> = result.ok ? {} : result.error.fields;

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

        test.each(["get", "delete"] as const)("is thrown from %s(), which has no input to correct", async (methodName) =>
        {
            const scripted = new ScriptedFetch().answerJson(422, { errors: { id: ["Invalid."] } });
            const failure = await FailureCapture.rejection(async () => await clientWith(scripted)[methodName]("/data/events/x"), RequestFailedError);

            expect(failure.status).toBe(422);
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

            expect(await client.get<{ readonly late: boolean }>("/data/events")).toEqual({ status: 200, data: { late: true } });
            expect(fetchSpy.mock.calls[0]?.[0]).toBe(`${ORIGIN}/data/events`);
        });
    });

    test("a refused address throws before anything is sent", async () =>
    {
        const scripted = new ScriptedFetch();

        await FailureCapture.rejection(async () => await clientWith(scripted).get("https://elsewhere.example/"), CrossOriginRequestError);

        expect(scripted.requests).toEqual([]);
    });
});
