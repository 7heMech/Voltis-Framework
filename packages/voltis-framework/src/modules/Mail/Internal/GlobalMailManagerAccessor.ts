import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import type { MailManager } from "@voltis/modules/Mail/MailManager";

/**
 * The slot the `Mail` facade and the `mail()` helper read the bound
 * `MailManager` from. A global is the right tool here for the reason it
 * is for `Hash`: a route closure, or a static facade, has no constructor
 * to be handed the manager through. A class that is wired injects
 * `MailManager` instead. Why the slot lives on `globalThis` is documented
 * once, on `GlobalServiceSlot`.
 */
const mailManagerSlot = new GlobalServiceSlot<MailManager>({
    slotKey: "voltis.framework.GlobalMailManagerAccessor.slot",
    serviceLabel: "Mail.* / MailManager",
    bootHint:
        "was used before the Mail module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/mail.ts' exists) " +
        "before reading any Mail.* method.",
});

export function setGlobalMailManager(manager: MailManager): void
{
    mailManagerSlot.bind(manager);
}

export function getGlobalMailManager(): MailManager
{
    return mailManagerSlot.get();
}

export function hasGlobalMailManager(): boolean
{
    return mailManagerSlot.isBound();
}

export function resetGlobalMailManager(): void
{
    mailManagerSlot.reset();
}
