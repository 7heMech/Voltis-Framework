import type { PasswordManager } from "@voltis/modules/Auth/PasswordManager";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";

/**
 * The slot behind the `Passwords` facade and the `passwords()` helper.
 * Why its state lives on `globalThis`, and what reading an unbound slot
 * does, is documented once, on `GlobalServiceSlot`.
 */
const passwordManagerSlot = new GlobalServiceSlot<PasswordManager>({
    slotKey: "voltis.framework.GlobalPasswordManagerAccessor.slot",
    serviceLabel: "Passwords.* / PasswordManager",
    bootHint:
        "was used before the Auth module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/auth.ts' exists) " +
        "before reading any Passwords.* method.",
});

export function setGlobalPasswordManager(manager: PasswordManager): void
{
    passwordManagerSlot.bind(manager);
}

export function getGlobalPasswordManager(): PasswordManager
{
    return passwordManagerSlot.get();
}

export function hasGlobalPasswordManager(): boolean
{
    return passwordManagerSlot.isBound();
}

export function resetGlobalPasswordManager(): void
{
    passwordManagerSlot.reset();
}
