// Composed over `queue-live-app` as `main.ts`.
// The base entry, with the application's job kernel handed to the app, as
// the template's `bootstrap/App.ts` hands it, so a spawned worker decides
// a job's failure through the kernel's mapped handlers.
import { Application } from "@voltis/modules/System/Application";
import { JobKernel } from "./bootstrap/JobKernel";

process.exit(await new Application({ basePath: import.meta.dir, kernels: { job: new JobKernel() } }).runFromCommandLine());
