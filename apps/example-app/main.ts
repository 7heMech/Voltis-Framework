import { createApplication } from '@bootstrap/App';

// The single entry for every channel: `bun main.ts` (and the compiled
// bundle) serves HTTP, while `bun main.ts <command>` — or in production
// `bun dist/main.compiled.js <command>` — dispatches a console command.
// `serve` keeps its promise pending for the server's lifetime (signal
// handlers own shutdown), so the process.exit below only fires for
// one-shot commands.
const app = createApplication(import.meta.dir);

try
{
    const argumentVector = process.argv.slice(2);
    const consoleArgumentVector = argumentVector.length > 0 ? argumentVector : ['serve'];

    // bootForCommand keeps the boot narrative out of one-shot command
    // output (`-v`/`-vv` restore it per run; file logs always get
    // everything); `serve` keeps the full narrative on the terminal.
    await app.bootForCommand(consoleArgumentVector);

    const exitCode = await app.handleCommand(consoleArgumentVector);

    process.exit(exitCode);
}
catch
{
    // The framework has already printed a clear error banner via FatalBootErrorReporter.
    // Exit here so fatal boot/run errors are terminal for production processes.
    process.exit(1);
}
