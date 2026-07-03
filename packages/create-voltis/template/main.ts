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
    await app.boot();

    const argumentVector = process.argv.slice(2);
    const exitCode = await app.handleCommand(argumentVector.length > 0 ? argumentVector : ['serve']);

    process.exit(exitCode);
}
catch
{
    // The framework has already printed a clear error banner via FatalBootErrorReporter.
    // Exit here so fatal boot/run errors are terminal for production processes.
    process.exit(1);
}
