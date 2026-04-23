import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";

export abstract class Module
{
    public abstract register(container: ServiceContainer): void;

    public boot(container: ServiceContainer): void | Promise<void>
    {
        void container;
    }
}
