import { Application } from "#voltis/modules/System/Application";

// A hand-written entry, composed in as `main.ts`: it boots and dispatches
// a command itself rather than through `runFromCommandLine()`, so it never
// hands a lease thread over. With no arguments it boots and serves HTTP,
// which is what a queue worker's lease thread, started from this file with
// no arguments of its own, would do if `Application.boot()` let it.
const application = new Application({ basePath: import.meta.dir });
const commandArguments = process.argv.slice(2);

if (commandArguments.length === 0)
{
    await application.boot();
    application.run();
}
else
{
    await application.bootForCommand(commandArguments);

    const exitCode = await application.handleCommand(commandArguments);

    await application.shutdown();
    process.exit(exitCode);
}
