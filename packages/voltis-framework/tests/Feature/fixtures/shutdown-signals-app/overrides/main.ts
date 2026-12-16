// Composed over `minimal-app` as `main.ts` (the base carries none).
import { App } from "#voltis/modules/System/main";

// Unlike every other feature fixture, this one has a real entry point: the
// signal-shutdown tests spawn it as its own OS process so they can observe
// genuine process-level semantics — SIGTERM/SIGINT delivery, exit codes, and
// the shutdown narrative on stdout/stderr.
//
// Deliberately plain `boot()` + `run()` rather than a console `serve`
// dispatch: `bun main.ts` puts no wrapper process between the signal and the
// application under test, and leaves no shutdown observer attached, so the
// framework's own fallback diagnostics are what the tests see.
const application = new App({ basePath: import.meta.dir });

try
{
    await application.boot();

    if (application.config<boolean>("app.hangShutdownCallback", false) === true)
    {
        application.onShutdown(() => new Promise<void>(() => {
            // Never settles — the shutdown watchdog is the only thing that
            // can end this process once a signal arrives.
        }));
    }

    if (application.config<boolean>("app.attachShutdownObserver", false) === true)
    {
        const observerThrows = application.config<boolean>("app.observerThrowsOnForcedExit", false) === true;

        application.onShutdownProgress({
            shutdownStarted: function (): void {},
            drainProgress: function (): void {},
            stepFinished: function (): void {},
            shutdownFinished: function (): void {},
            forcedExit: function (signalName: string): void
            {
                if (observerThrows === true)
                {
                    throw new Error(`Observer refused to announce ${signalName}.`);
                }

                // Written synchronously: the forced exit follows immediately,
                // so nothing queued through the logger would survive.
                process.stdout.write(`FIXTURE_OBSERVER_SAW_FORCED_EXIT:${signalName}\n`);
            },
        });
    }

    const slowShutdownCallbackMs = application.config<number>("app.slowShutdownCallbackMs", 0);

    if (slowShutdownCallbackMs > 0)
    {
        application.onShutdown(() => new Promise<void>((resolve) => {
            setTimeout(resolve, slowShutdownCallbackMs);
        }));
    }

    application.run();

    if (application.config<boolean>("app.programmaticShutdown", false) === true)
    {
        // A sequence started by CODE, not a signal — the signal-join tests
        // send SIGTERM while it is mid-flight (held open by the slow
        // callback above). The marker tells the spawning test the sequence
        // is genuinely running before it signals.
        const programmaticShutdown = application.shutdown();
        process.stdout.write("FIXTURE_PROGRAMMATIC_SHUTDOWN_STARTED\n");

        programmaticShutdown.catch(function (shutdownError: unknown): void {
            process.stderr.write(`FIXTURE_PROGRAMMATIC_SHUTDOWN_FAILED:${String(shutdownError)}\n`);
        });
    }
}
catch
{
    // The framework has already printed its fatal banner via
    // FatalBootErrorReporter; exit non-zero so a broken fixture fails the
    // spawning test loudly instead of hanging it.
    process.exit(1);
}
