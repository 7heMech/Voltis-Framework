/**
 * How a user's email address came to be changed, as
 * `EmailChangedEvent` reports it:
 *
 * - `Confirmed`: the signed-in user asked for the change and proved
 *   the new address, with `context.auth.confirmEmailChange()`.
 * - `Set`: the app's own code replaced the address, with
 *   `Auth.changeEmail()`.
 */
export const EmailChangeReason = {
    Confirmed: "confirmed",
    Set: "set",
} as const;

export type EmailChangeReason = typeof EmailChangeReason[keyof typeof EmailChangeReason];
