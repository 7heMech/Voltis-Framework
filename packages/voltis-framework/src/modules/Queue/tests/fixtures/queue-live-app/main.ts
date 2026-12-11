import { Application } from "#voltis/modules/System/Application";

// The queue's live cases spawn this entry as a real OS process: `bun
// main.ts queue:work --connection=database` for a worker, `bun main.ts
// queue:start --workers=2 --connection=database` for a supervisor. It is
// the template's own entry, so a worker's lease thread is handed over before
// anything boots, as `runFromCommandLine()` arranges.
process.exit(await new Application({ basePath: import.meta.dir }).runFromCommandLine());
