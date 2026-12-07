import type { MagicLinkManager } from "@voltis/modules/Auth/MagicLinkManager";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";

/**
 * The slot behind the `MagicLinks` facade and the `magicLinks()` helper.
 * Why its state lives on `globalThis`, and what reading an unbound slot
 * does, is documented once, on `GlobalServiceSlot`.
 */
const magicLinkManagerSlot = new GlobalServiceSlot<MagicLinkManager>({
    slotKey: "voltis.framework.GlobalMagicLinkManagerAccessor.slot",
    serviceLabel: "MagicLinks.* / MagicLinkManager",
    bootHint:
        "was used before the Auth module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/auth.ts' exists) " +
        "before reading any MagicLinks.* method.",
});

export function setGlobalMagicLinkManager(manager: MagicLinkManager): void
{
    magicLinkManagerSlot.bind(manager);
}

export function getGlobalMagicLinkManager(): MagicLinkManager
{
    return magicLinkManagerSlot.get();
}

export function hasGlobalMagicLinkManager(): boolean
{
    return magicLinkManagerSlot.isBound();
}

export function resetGlobalMagicLinkManager(): void
{
    magicLinkManagerSlot.reset();
}
