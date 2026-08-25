import { createApplication } from '@bootstrap/App';

// The single entry for every channel: `bun main.ts` (and the compiled
// bundle) serves HTTP, while `bun main.ts <command>` — or in production
// `bun dist/main.compiled.js <command>` — dispatches a console command.
// `serve` keeps its promise pending for the server's lifetime (signal
// handlers own shutdown), so the process.exit calls below only fire for
// one-shot commands.
const app = createApplication(import.meta.dir);

const argumentVector = process.argv.slice(2);
const consoleArgumentVector = argumentVector.length > 0 ? argumentVector : ['serve'];

try
{
    // bootForCommand keeps the boot narrative out of one-shot command
    // output (`-v`/`-vv` restore it per run; file logs always get
    // everything); `serve` keeps the full narrative on the terminal.
    await app.bootForCommand(consoleArgumentVector);
}
catch
{
    // Fatal boot errors have already printed their banner via
    // FatalBootErrorReporter — exit non-zero so failures are terminal
    // for production processes.
    process.exit(1);
}

let exitCode: number;

try
{
    exitCode = await app.handleCommand(consoleArgumentVector);
}
catch (dispatchError)
{
    // A dispatch failure after a successful boot surfaces here — print
    // the message and fall through to the shutdown below, so a failed
    // command still tears down what the boot opened.
    console.error(dispatchError instanceof Error ? dispatchError.message : String(dispatchError));
    exitCode = 1;
}

// One-shot commands settle here (`serve` never does — its signal
// handlers own teardown and exit). The graceful shutdown runs on the
// success AND the failure path alike: a failed command still drains
// database pools and flushes the log transports carrying the failure's
// own log lines — losing those would be the worst moment to skip
// teardown. A teardown failure exits non-zero even when the command
// succeeded: a run that cannot tear down cleanly is not a clean run.
try
{
    await app.shutdown();
}
catch
{
    // The shutdown coordinator has already logged the failing step.
    process.exit(1);
}

process.exit(exitCode);
