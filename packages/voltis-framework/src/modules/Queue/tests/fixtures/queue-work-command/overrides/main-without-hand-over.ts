// Composed over `queue-live-app` as `main.ts`.
// A hand-written entry, as the docs allow, that never calls
// runFromCommandLine(), so it never hands a lease thread over: with no
// arguments it boots and serves, which is what a lease thread running
// this file would try to do. With arguments it runs the command.
import { Application } from "#voltis/modules/System/Application";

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
