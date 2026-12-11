// Composed over `console-app` as `modules/Transfers/TransfersModule.ts`.
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import type { RuleRegistry } from "#voltis/modules/Validation/main";
import { TransferBudget } from "./Application/Services/TransferBudget";
import { DailyLimitRule } from "./Infrastructure/Validation/Rules/DailyLimitRule";

export class TransfersModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // One budget per command invocation — the console channel's request.
        container.requestScoped(TransferBudget, TransferBudget);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        // The rule class itself stays unregistered: it is built for every use.
        const registry = await container.resolve<RuleRegistry>("RuleRegistry");
        registry.register("withinDailyLimit", DailyLimitRule);
    }
}
