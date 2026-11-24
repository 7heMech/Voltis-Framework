import { describe, expect, test } from "bun:test";

import { ScriptedFetch } from "@voltis/modules/Testing/Internal/Client/ScriptedFetch";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `voltis/client`'s suites send through this fetch. A fetch that
 * answered a request it had no answer for, or recorded the wrong
 * headers, would let a case about "nothing was sent" or "the token was
 * sent" pass for the wrong reason.
 */
describe("ScriptedFetch", () =>
{
    test("each request is recorded with its address, method, headers by lower-cased name, body, credentials, redirect and signal", async () =>
    {
        const scripted = new ScriptedFetch().answerJson(201, { id: 1 });
        const signal = new AbortController().signal;

        await scripted.fetch("https://app.test/action/events", {
            method: "POST",
            headers: { "Accept": "application/json", "X-CSRF-Token": "t" },
            body: "{\"a\":1}",
            credentials: "same-origin",
            redirect: "manual",
            signal: signal,
        });

        expect(scripted.latest).toEqual({
            address: "https://app.test/action/events",
            method: "POST",
            headers: { "accept": "application/json", "x-csrf-token": "t" },
            body: "{\"a\":1}",
            credentials: "same-origin",
            redirect: "manual",
            signal: signal,
        });
        expect(scripted.latest.signal).toBe(signal);
    });

    test("a request sent with no signal is recorded with a signal of null", async () =>
    {
        const scripted = new ScriptedFetch().answerEmpty(204);

        await scripted.fetch("https://app.test/data/events", {});

        expect(scripted.latest.signal).toBeNull();
    });

    test("answers come back in the order they were scripted: JSON, text and an empty body", async () =>
    {
        const scripted = new ScriptedFetch().answerJson(200, [1]).answerText(500, "<p>x</p>").answerEmpty(204);

        const json = await scripted.fetch("/a", {});
        const text = await scripted.fetch("/b", {});
        const empty = await scripted.fetch("/c", {});

        expect([json.status, await json.json()]).toEqual([200, [1]]);
        expect([text.status, await text.text()]).toEqual([500, "<p>x</p>"]);
        expect([empty.status, await empty.text()]).toEqual([204, ""]);
    });

    test("an opaque redirect reports the type a browser gives a redirect it did not follow", async () =>
    {
        const answer = await new ScriptedFetch().answerOpaqueRedirect().fetch("/a", {});

        expect(answer.type).toBe("opaqueredirect");
    });

    test("failWith() rejects as fetch() does when nothing could be sent, with the error given", async () =>
    {
        const failure = new TypeError("Failed to fetch");
        const rejection = await FailureCapture.rejection(() => new ScriptedFetch().failWith(failure).fetch("/a", {}));

        expect(rejection).toBe(failure);
    });

    describe("holdUntilAborted()", () =>
    {
        test("leaves the request unanswered until its signal aborts, then rejects with the signal's reason", async () =>
        {
            const controller = new AbortController();
            const held = new ScriptedFetch().holdUntilAborted().fetch("/a", { signal: controller.signal });
            let hasSettled = false;

            void held.then(() => { hasSettled = true; }, () => { hasSettled = true; });
            await Promise.resolve();

            expect(hasSettled).toBe(false);

            controller.abort();

            expect(await FailureCapture.rejection(() => held)).toBe(controller.signal.reason);
        });

        test("a signal that has already aborted rejects at once, with its reason", async () =>
        {
            const reason = new Error("no longer wanted");
            const signal = AbortSignal.abort(reason);

            expect(await FailureCapture.rejection(() => new ScriptedFetch().holdUntilAborted().fetch("/a", { signal: signal }))).toBe(reason);
        });

        test("a request sent with no signal rejects saying so, since nothing could ever answer it", async () =>
        {
            const rejection = await FailureCapture.rejection(() => new ScriptedFetch().holdUntilAborted().fetch("/a", {}));

            expect((rejection as Error).message).toBe("ScriptedFetch was told to hold a request until it is aborted, and the request was sent with no signal.");
        });
    });

    test("a request with no answer left rejects, naming its method and address, and is still recorded", async () =>
    {
        const scripted = new ScriptedFetch();
        const rejection = await FailureCapture.rejection(() => scripted.fetch("https://app.test/x", { method: "DELETE" }));

        expect((rejection as Error).message).toBe("ScriptedFetch has no answer scripted for DELETE https://app.test/x.");
        expect(scripted.requests).toHaveLength(1);
    });
});
