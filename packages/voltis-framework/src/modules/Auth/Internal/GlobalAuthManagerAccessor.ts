import type { AuthManager } from "@voltis/modules/Auth/AuthManager";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";

/**
 * The slot behind the `Auth` facade and the `auth()` helper. Why its
 * state lives on `globalThis`, and what reading an unbound slot does,
 * is documented once, on `GlobalServiceSlot`.
 */
const authManagerSlot = new GlobalServiceSlot<AuthManager>({
    slotKey: "voltis.framework.GlobalAuthManagerAccessor.slot",
    serviceLabel: "Auth.* / AuthManager",
    bootHint:
        "was used before the Auth module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/auth.ts' exists) " +
        "before reading any Auth.* method.",
});

export function setGlobalAuthManager(manager: AuthManager): void
{
    authManagerSlot.bind(manager);
}

export function getGlobalAuthManager(): AuthManager
{
    return authManagerSlot.get();
}

export function hasGlobalAuthManager(): boolean
{
    return authManagerSlot.isBound();
}

export function resetGlobalAuthManager(): void
{
    authManagerSlot.reset();
}
