import { join as joinPath } from "node:path";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Composes the shared events scenario: `minimal-app` with the `Signals`
 * module, which wires every kind of reaction in its `events()` hook, the
 * `Audit` module, which listens to one of its application events, and the
 * app's log written as JSON lines to a file in its `storage/`. The app
 * has no database, and needs none: a dispatch sends no SQL, and neither
 * does a commit with nothing to write.
 *
 * What a request's listeners heard comes back in its response, and what a
 * command's listeners heard in a record on the `Witness` channel.
 *
 * The HTTP, console and lifecycle suites drive this same app, so the
 * composition lives here once.
 */
export class EventsAppFixture
{
    public static readonly displayName: string = "EventsAppFixture";

    private static readonly MODULE_FILES: readonly string[] = [
        "modules/Audit/Application/Listeners/HearSignal.ts",
        "modules/Audit/AuditModule.ts",
        "modules/Signals/Application/Events/NoticeEvent.ts",
        "modules/Signals/Application/Events/SignalEvent.ts",
        "modules/Signals/Application/Events/SignalRaisedEvent.ts",
        "modules/Signals/Application/Listeners/EchoSignal.ts",
        "modules/Signals/Application/Listeners/LogNotice.ts",
        "modules/Signals/Application/Listeners/NoteSignal.ts",
        "modules/Signals/Application/Listeners/SignalAuditor.ts",
        "modules/Signals/Application/Services/SignalTrail.ts",
        "modules/Signals/Interface/Commands/AnnounceUnscopedCommand.ts",
        "modules/Signals/Interface/Commands/RaiseSignalCommand.ts",
        "modules/Signals/Interface/Controllers/SignalsController.ts",
        "modules/Signals/Interface/Facades/Trail.ts",
        "modules/Signals/Interface/Routes/signals.routes.ts",
        "modules/Signals/SignalsModule.ts",
        "shared/Application/Events/ApplicationEvent.ts",
        "shared/Application/Listeners/Listener.ts",
        "shared/Application/Listeners/Subscriber.ts",
    ];

    /** Composes the scenario's app and returns its root. */
    public static compose(): Promise<string>
    {
        return FeatureFixtureComposer.compose("minimal-app", EventsAppFixture.overrides());
    }

    /**
     * The files the scenario lays over `minimal-app`: the two modules, the
     * shared bases they extend, and logging to a JSON file.
     */
    public static overrides(): FixtureOverrides
    {
        return {
            ...Object.fromEntries(EventsAppFixture.MODULE_FILES.map((relativePath) => [
                relativePath,
                { copyFrom: FeatureFixtureComposer.overridePath("events", relativePath) },
            ])),
            "config/logging.ts": {
                copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", "logging-file-json.ts"),
            },
        };
    }

    /** The JSON log file a composed app writes. */
    public static logFilePath(applicationRoot: string): string
    {
        return joinPath(applicationRoot, "storage/logs/app.log");
    }
}
