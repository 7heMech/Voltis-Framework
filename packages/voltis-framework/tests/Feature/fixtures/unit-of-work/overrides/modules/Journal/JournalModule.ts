// Composed over `minimal-app` as `modules/Journal/JournalModule.ts`.
import { Router } from "#voltis/modules/Http/main";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { registerJournalRoutes } from "./Interface/Routes/journal.routes";

// The module the unit-of-work feature suites compose into minimal-app:
// a table repository its controller and commands stage entries through,
// never committing them, so the unit of work's report at each scope's
// end has something to judge.
export class JournalModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the repository is a concrete class the
        // container builds from its constructor.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerJournalRoutes(router);
    }
}
