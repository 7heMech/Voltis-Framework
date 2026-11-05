import { describe, expect, test } from "bun:test";
import { ApplicationEvent } from "@voltis/modules/Application/main";
import { EventDispatcher, EventDispatcherClosedError, Events } from "@voltis/modules/Events/main";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { EventsAppFixture } from "../Support/EventsAppFixture";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";

/**
 * The dispatcher across a real boot and shutdown. Framework modules are
 * shared across boots, so each boot must build its own dispatcher and
 * listener registry, and connect the unit of work to it again: otherwise
 * a second boot would refuse its modules' listeners as duplicates, or its
 * connection as a second one. A shutdown closes the dispatcher, once the
 * userland modules' shutdown hooks have had their chance to dispatch.
 */

class LateEvent extends ApplicationEvent
{
}

/** A signal raised over HTTP, answered with the trail it left. */
async function trailOfSignal(featureApp: FeatureApp, signalName: string): Promise<readonly string[]>
{
    const response = await featureApp.fetch("/signals/raise-on-commit", {
        method: "POST",
        headers: { "Accept": "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ name: signalName }),
    });
    const answer = await response.json() as { readonly trail: readonly string[] };

    return answer.trail;
}

describe("the event dispatcher across a boot and a shutdown (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a second boot of the same app builds its own dispatcher: its modules register again unrefused, each listener runs once, and its commits reach them", async () => {
        const applicationRoot = await EventsAppFixture.compose();
        const firstApp = await FeatureApp.serve(applicationRoot);
        const firstDispatcher = Events.current();

        await trailOfSignal(firstApp, "first boot");
        await firstApp.shutdown();
        FeatureTestHarness.resetFrameworkGlobals();

        const secondApp = await FeatureApp.serve(applicationRoot);

        expect(Events.current()).not.toBe(firstDispatcher);
        expect(await trailOfSignal(secondApp, "second boot")).toEqual([
            "audit: second boot",
            "note: second boot",
            "echo: second boot",
            "auditor: second boot",
            "base: second boot",
        ]);
    });

    test("the facade fronts the dispatcher the container holds", async () => {
        const featureApp = await FeatureApp.boot(await EventsAppFixture.compose());

        expect(await featureApp.app.container.resolve(EventDispatcher)).toBe(Events.current());
    });

    test("a module's shutdown hook still dispatches, reaching its listener, and a dispatch after the shutdown is refused", async () => {
        const applicationRoot = await EventsAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        await featureApp.app.shutdown();

        const entries = await LogFileReader.entriesThrough(
            EventsAppFixture.logFilePath(applicationRoot),
            "the record of the shutdown notice",
            (entry) => entry.channel === "Witness" && entry.context["notice"] === "shutting down"
        );
        const refusal = await FailureCapture.rejection(async () => await Events.dispatch(new LateEvent()), EventDispatcherClosedError);

        expect(entries.at(-1)?.context).toEqual({ notice: "shutting down", insideScope: false });
        expect(refusal.message).toContain("LateEvent");
    });
});
