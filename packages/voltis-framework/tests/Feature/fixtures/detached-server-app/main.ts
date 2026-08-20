import { createApplication } from "./bootstrap/App";

// The detached-server feature tests exercise this entry exactly the way
// `server:start` does: the launcher spawns `bun main.ts serve --detached
// --no-ansi` from the app root, so the entry must dispatch argv through the
// console channel — the same single-entry shape a create-voltis app ships.
// (The import above is relative rather than `@bootstrap/...` because the
// fixture is composed into a temp directory where no tsconfig alias exists.)
const application = createApplication(import.meta.dir);

try
{
    const argumentVector = process.argv.slice(2);
    const consoleArgumentVector = argumentVector.length > 0 ? argumentVector : ["serve"];

    await application.bootForCommand(consoleArgumentVector);

    const exitCode = await application.handleCommand(consoleArgumentVector);

    // One-shot commands settle here (`serve` never does — its signal
    // handlers own teardown and exit): run the graceful shutdown before
    // exiting on the command's own code, mirroring the create-voltis
    // entry shape.
    await application.shutdown();

    process.exit(exitCode);
}
catch
{
    // The framework has already printed its fatal banner via
    // FatalBootErrorReporter (and a failed teardown has logged its failing
    // step) — exit non-zero so a failed boot surfaces to the
    // `server:start` launcher as a dead child, never as a silently
    // detached process.
    process.exit(1);
}
