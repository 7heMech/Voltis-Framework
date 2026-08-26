import { createApplication } from '@bootstrap/App';

// The single entry for every channel: `bun main.ts` (and the compiled
// bundle) serves HTTP, while `bun main.ts <command>` — or in production
// `bun dist/main.compiled.js <command>` — dispatches a console command.
//
// runFromCommandLine owns the whole sequence — boot, dispatch, and the
// graceful shutdown (database pool drains and log flushes run on the
// failure path too) — and returns the exit code. `serve` never settles
// it: the server's signal handlers own teardown and exit, so the
// process.exit below only fires for one-shot commands.
const app = createApplication(import.meta.dir);

process.exit(await app.runFromCommandLine());
