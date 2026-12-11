import { App } from "#voltis/modules/System/main";

// The live channel tests spawn this entry as a real OS process — `bun
// main.ts serve` for the startup-box cases, `bun main.ts db:probe` for
// the one-shot close story. Unlike the template entry it deliberately
// ends WITHOUT process.exit(): once a one-shot command settles and
// shutdown() drains the database pools, nothing may keep the event
// loop alive (pool sockets closed, reaper timer unref'd), so the
// process exiting on its own IS the assertion. `serve` never settles,
// leaving Application.run()'s signal handlers to own that shape.
const application = new App({ basePath: import.meta.dir });

try
{
    const argumentVector = process.argv.slice(2);
    const consoleArgumentVector = argumentVector.length > 0 ? argumentVector : ["serve"];

    await application.bootForCommand(consoleArgumentVector);

    const exitCode = await application.handleCommand(consoleArgumentVector);

    await application.shutdown();

    // Written AFTER the graceful shutdown settles, so a spawning test
    // that sees this marker knows the drain completed — and can then
    // require the natural exit that nothing below arranges.
    process.stdout.write(`LIVE_APP_COMMAND_SETTLED:${exitCode}\n`);
}
catch
{
    // The framework has already printed its fatal banner via
    // FatalBootErrorReporter; exit non-zero so a broken fixture fails
    // the spawning test loudly instead of hanging it.
    process.exit(1);
}
