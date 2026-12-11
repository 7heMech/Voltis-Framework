import type { SupervisedDevelopmentProcess } from "#voltis/modules/Console/Development/Types/SupervisedDevelopmentProcess";

/**
 * How an attempt to start one of the `dev` command's processes ended:
 * the process is running, or it could not be started at all, because
 * starting it threw (Bun's executable missing, the application's folder
 * gone, no more processes allowed). A process that starts and then
 * exits, as a server with a syntax error does, is `started`: its exit
 * is heard and reported on its own.
 */
export type DevelopmentProcessStartOutcome =
    | { readonly outcome: "started"; readonly supervisedProcess: SupervisedDevelopmentProcess }
    | { readonly outcome: "spawn-failed"; readonly failure: unknown };
