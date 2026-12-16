// Composed over `live-app` as `modules/Wiki/Infrastructure/Providers/WikiServiceProvider.ts`.
import { ServiceProvider } from "#voltis/modules/System/main";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { WikiPageRepository } from "../Persistence/WikiPageRepository";

// The module's composition root: binds the page repository's contract to
// the repository that implements it.
export class WikiServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind("WikiPageRepositoryInterface", WikiPageRepository);
    }

    public override boot(_container: ServiceContainer): void
    {
        // Nothing to set up once every module has registered.
    }
}
