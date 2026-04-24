import type { ConfigModuleContribution } from "@voltis/modules/Config/Types/ConfigModuleContribution";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

export abstract class Module
{
    public abstract register(container: ServiceContainer): void;

    public config(): ConfigModuleContribution | null
    {
        return null;
    }

    public boot(container: ServiceContainer): void | Promise<void>
    {
        void container;
    }
}
