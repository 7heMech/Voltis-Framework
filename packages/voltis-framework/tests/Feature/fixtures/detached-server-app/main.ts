import { createApplication } from "./bootstrap/App";

// The detached-server feature tests exercise this entry exactly the way
// `server:start` does: the launcher spawns `bun main.ts serve --detached
// --no-ansi` from the app root, so the entry must dispatch argv through the
// console channel — the same single-entry shape a create-voltis app ships.
// (The import above is relative rather than `@bootstrap/...` because the
// fixture is composed into a temp directory where no tsconfig alias exists.)
const application = createApplication(import.meta.dir);

const argumentVector = process.argv.slice(2);
const consoleArgumentVector = argumentVector.length > 0 ? argumentVector : ["serve"];

try
{
    await application.bootForCommand(consoleArgumentVector);
}
catch
{
    // The framework has already printed its fatal banner via
    // FatalBootErrorReporter — exit non-zero so a failed boot surfaces to
    // the `server:start` launcher as a dead child, never as a silently
    // detached process.
    process.exit(1);
}

let exitCode: number;

try
{
    exitCode = await application.handleCommand(consoleArgumentVector);
}
catch (dispatchError)
{
    // A dispatch failure after a successful boot surfaces here — print
    // the message and fall through to the shutdown below, mirroring the
    // create-voltis entry shape.
    console.error(dispatchError instanceof Error ? dispatchError.message : String(dispatchError));
    exitCode = 1;
}

// One-shot commands settle here (`serve` never does — its signal
// handlers own teardown and exit): the graceful shutdown runs on the
// success AND the failure path alike before exiting on the command's own
// code, mirroring the create-voltis entry shape.
try
{
    await application.shutdown();
}
catch
{
    // The shutdown coordinator has already logged the failing step.
    process.exit(1);
}

process.exit(exitCode);
