/**
 * How a user's password came to be changed, as `PasswordChangedEvent`
 * reports it:
 *
 * - `Reset`: `Passwords.reset()` used a reset link or a first-password
 *   link.
 * - `Change`: the signed-in user changed it, with
 *   `context.auth.changePassword()`, after giving their current one.
 * - `Set`: the app's own code set it, with `Passwords.set()`.
 */
export const PasswordChangeReason = {
    Reset: "reset",
    Change: "change",
    Set: "set",
} as const;

export type PasswordChangeReason = typeof PasswordChangeReason[keyof typeof PasswordChangeReason];
