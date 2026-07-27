import { App } from "@voltis/modules/System/main";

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

    application.run();
}
catch
{
    // The framework has already printed its fatal banner via
    // FatalBootErrorReporter; exit non-zero so a broken fixture fails the
    // spawning test loudly instead of hanging it.
    process.exit(1);
}
