import { describe, expect, test } from "bun:test";
import { EventsAppFixture } from "../Support/EventsAppFixture";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry } from "../Support/LogFileReader";

/**
 * Events through a booted app and the real HTTP kernel: what a module's
 * `events()` hook wires, reached by a request, which the module tiers
 * build by hand. Listener classes and a subscriber are resolved in the
 * request's own scope, sharing its request-scoped trail, a closure reaches
 * it through a facade, and modules' listeners run in the order of their
 * file paths. The unit of work a commit reaches its listeners through is
 * the one the boot connected, and the two ways of delivering part on a
 * listener's failure: a dispatch fails the request, and a commit that has
 * stood logs it.
 */

type TrailAnswer = { readonly trailId: string; readonly trail: readonly string[] };

/** A signal raised through `path`, answered as its status and the trail it left. */
async function raiseSignal(featureApp: FeatureApp, path: string, signalName: string): Promise<{ readonly status: number; readonly answer: TrailAnswer }>
{
    const response = await featureApp.fetch(path, {
        method: "POST",
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ name: signalName }),
    });

    return { status: response.status, answer: await response.json() as TrailAnswer };
}

/** The whole trail a signal leaves when every listener runs, in the order they run. */
function everyListenerHeard(signalName: string): readonly string[]
{
    return [
        `audit: ${signalName}`,
        `note: ${signalName}`,
        `echo: ${signalName}`,
        `auditor: ${signalName}`,
        `base: ${signalName}`,
    ];
}

/** Every record up to and including the first at error level. */
function entriesThroughFirstError(applicationRoot: string): Promise<readonly LoggedEntry[]>
{
    return LogFileReader.entriesThrough(
        EventsAppFixture.logFilePath(applicationRoot),
        "the first error record",
        (entry) => entry.level === "error"
    );
}

/** The records the echo listener left: it runs after the listener that fails. */
function echoRecords(entries: readonly LoggedEntry[]): readonly LoggedEntry[]
{
    return entries.filter((entry) => entry.channel === "Witness" && entry.message === "The echo listener heard a signal.");
}

describe("a module's listeners, reached by a request through the HTTP kernel (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a controller's dispatch() runs every listener before the response: other modules' by file path, then the module's own in registration order, then a base class's", async () => {
        const featureApp = await FeatureApp.serve(await EventsAppFixture.compose());

        const { status, answer } = await raiseSignal(featureApp, "/signals/raise", "first");

        expect(status).toBe(200);
        expect(answer.trail).toEqual(everyListenerHeard("first"));
    });

    test("each request gets its own request-scoped dependency: the listeners of a second request share a new trail, holding nothing of the first's", async () => {
        const featureApp = await FeatureApp.serve(await EventsAppFixture.compose());

        const first = await raiseSignal(featureApp, "/signals/raise", "first");
        const second = await raiseSignal(featureApp, "/signals/raise", "second");

        expect(second.answer.trailId).not.toBe(first.answer.trailId);
        expect(first.answer.trail).toEqual(everyListenerHeard("first"));
        expect(second.answer.trail).toEqual(everyListenerHeard("second"));
    });

    test("the Events facade and the events() helper reach the same dispatcher a base's dispatch() does", async () => {
        const featureApp = await FeatureApp.serve(await EventsAppFixture.compose());

        const throughFacade = await raiseSignal(featureApp, "/signals/raise-through-facade", "ignored");
        const throughHelper = await raiseSignal(featureApp, "/signals/raise-through-helper", "ignored");

        expect(throughFacade.answer.trail).toEqual(everyListenerHeard("through the facade"));
        expect(throughHelper.answer.trail).toEqual(everyListenerHeard("through the helper"));
    });

    test("a listener's failure in a dispatch stops the listeners after it and fails the request, through the HTTP exception layer", async () => {
        const applicationRoot = await EventsAppFixture.compose();
        const featureApp = await FeatureApp.serve(applicationRoot);

        const response = await featureApp.fetch("/signals/raise", {
            method: "POST",
            headers: { "Accept": "application/json", "Content-Type": "application/json" },
            body: JSON.stringify({ name: "explosive" }),
        });
        const entries = await entriesThroughFirstError(applicationRoot);
        const failureRecord = entries.at(-1);

        expect(response.status).toBe(500);
        // The body carries the request's id, the same one the response's
        // header does, so a client can quote either.
        expect(await response.json()).toEqual({
            code: "internal_server_error",
            message: "500 Internal Server Error",
            requestId: response.headers.get("X-Request-Id"),
        });
        expect(response.headers.get("X-Request-Id")).toMatch(/^[0-9a-f-]{36}$/);
        expect(echoRecords(entries)).toEqual([]);
        expect(failureRecord?.channel).toBe("HTTP");
        expect(failureRecord?.message).toBe("Unhandled exception on POST /signals/raise");
        expect((failureRecord?.context["error"] as Error | undefined)?.message).toBe("The note listener failed.");
    });

    test("a controller's commit({ events }) with nothing to write delivers them before it returns, through the unit of work the boot connected to the dispatcher", async () => {
        const featureApp = await FeatureApp.serve(await EventsAppFixture.compose());

        const { status, answer } = await raiseSignal(featureApp, "/signals/raise-on-commit", "declared");

        expect(status).toBe(200);
        expect(answer.trail).toEqual(everyListenerHeard("declared"));
    });

    test("a listener's failure on a commit's event is logged, naming the event, and the request still succeeds: the commit has stood", async () => {
        const applicationRoot = await EventsAppFixture.compose();
        const featureApp = await FeatureApp.serve(applicationRoot);

        const { status, answer } = await raiseSignal(featureApp, "/signals/raise-on-commit", "explosive");
        const entries = await entriesThroughFirstError(applicationRoot);
        const failureRecord = entries.at(-1);

        expect(status).toBe(200);
        expect(answer.trail).toEqual(["audit: explosive"]);
        expect(failureRecord?.channel).toBe("Database");
        expect(failureRecord?.context).toEqual({
            hookPosition: 1,
            error: "NoteSignal failed handling SignalRaisedEvent after its commit had stood: Error: The note listener failed.",
        });
    });
});
