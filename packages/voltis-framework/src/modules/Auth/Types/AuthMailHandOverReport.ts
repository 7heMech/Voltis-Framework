import type { AuthMailHandOverOutcome } from "#voltis/modules/Auth/Enums/AuthMailHandOverOutcome";
import type { AuthMailNotSentError } from "#voltis/modules/Auth/Errors/AuthMailNotSentError";

/**
 * What `AuthMailOutbox.handOver()` answers: the hand-over's `outcome`,
 * and, when the outcome is `send-failed`, the `error` that says why.
 */
export type AuthMailHandOverReport =
    | { readonly outcome: Exclude<AuthMailHandOverOutcome, typeof AuthMailHandOverOutcome.SendFailed> }
    | { readonly outcome: typeof AuthMailHandOverOutcome.SendFailed; readonly error: AuthMailNotSentError };
