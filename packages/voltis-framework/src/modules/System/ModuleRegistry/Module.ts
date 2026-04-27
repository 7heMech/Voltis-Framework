import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { MiddlewareRegistrationContext } from "@voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";

export abstract class Module
{
    public abstract register(container: ServiceContainer): void;

    public config(): ConfigModuleContribution | null
    {
        return null;
    }

    public middleware(context: MiddlewareRegistrationContext): void
    {
        void context;
    }

    public boot(container: ServiceContainer): void | Promise<void>
    {
        void container;
    }
}
