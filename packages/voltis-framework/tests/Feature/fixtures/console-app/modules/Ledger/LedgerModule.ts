import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { Module } from "@voltis/modules/System/ModuleRegistry/Module";

export class LedgerModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // Commands are auto-discovered from Interface/Commands/ and their
        // constructor dependencies (LedgerJournal) auto-resolve through the
        // dependency map — no explicit bindings needed.
        void container;
    }
}
