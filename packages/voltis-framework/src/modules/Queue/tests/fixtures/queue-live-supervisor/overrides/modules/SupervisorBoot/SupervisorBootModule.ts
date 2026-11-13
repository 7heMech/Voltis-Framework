// Composed over `queue-live-app` as `modules/SupervisorBoot/SupervisorBootModule.ts`.
import { appendFileSync, mkdirSync } from "node:fs";
import { join as joinPath } from "node:path";

import { app } from "@voltis/modules/System/Helpers/app";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

/**
 * Notes every boot of the app as one JSON line in
 * `storage/supervisor-boots.jsonl` under the app's root: the pid of the process
 * that booted it and its command line. A process that runs without
 * booting the app, as the queue supervisor does, never reaches a module's
 * `register()`, so it writes nothing here.
 */
export class SupervisorBootModule extends Module
{
    public register(): void
    {
        const storageDirectory = joinPath(app().applicationBasePath, "storage");

        mkdirSync(storageDirectory, { recursive: true });
        appendFileSync(
            joinPath(storageDirectory, "supervisor-boots.jsonl"),
            `${JSON.stringify({ pid: process.pid, argv: process.argv.slice(2) })}\n`,
            "utf-8"
        );
    }
}
