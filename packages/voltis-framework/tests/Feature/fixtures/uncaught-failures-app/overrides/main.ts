// Composed over `minimal-app` as `main.ts` (the base carries none).
import { createApplication } from "./bootstrap/App";

/**
 * The canonical entry an application ships: `runFromCommandLine()` serves
 * when given no arguments and runs a command otherwise, so the suite
 * reaches a served application, a long-running command and a one-shot
 * command through the same file a real deploy runs.
 */
const application = createApplication(import.meta.dir);

process.exit(await application.runFromCommandLine());
