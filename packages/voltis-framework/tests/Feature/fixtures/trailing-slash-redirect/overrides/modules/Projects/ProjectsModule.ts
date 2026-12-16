// Composed over `minimal-app` as `modules/Projects/ProjectsModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { registerProjectsRoutes } from "./Interface/Routes/projects.routes";

/**
 * The module whose routes have the shapes a path starting with `//` could
 * once match: two parameters as the first segments, and a greedy route at
 * the root. The cases that pin the trailing-slash redirect over a real
 * socket request them.
 */
export class ProjectsModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes are plain functions.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerProjectsRoutes(await container.resolve(Router));
    }
}
