import type { EmailVerifier } from "@voltis/modules/Auth/EmailVerifier";
import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";

/**
 * The slot behind the `EmailVerification` facade and the `emailVerification()` helper.
 * Why its state lives on `globalThis`, and what reading an unbound slot
 * does, is documented once, on `GlobalServiceSlot`.
 */
const emailVerifierSlot = new GlobalServiceSlot<EmailVerifier>({
    slotKey: "voltis.framework.GlobalEmailVerifierAccessor.slot",
    serviceLabel: "EmailVerification.* / EmailVerifier",
    bootHint:
        "was used before the Auth module finished its boot. " +
        "Ensure the Application has been instantiated (and 'config/auth.ts' exists) " +
        "before reading any EmailVerification.* method.",
});

export function setGlobalEmailVerifier(verifier: EmailVerifier): void
{
    emailVerifierSlot.bind(verifier);
}

export function getGlobalEmailVerifier(): EmailVerifier
{
    return emailVerifierSlot.get();
}

export function hasGlobalEmailVerifier(): boolean
{
    return emailVerifierSlot.isBound();
}

export function resetGlobalEmailVerifier(): void
{
    emailVerifierSlot.reset();
}
