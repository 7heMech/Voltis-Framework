import type { VerificationSendOutcome } from "@voltis/modules/Auth/Enums/VerificationSendOutcome";
import type { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";

/**
 * What `EmailVerification.send()` did: its `outcome`, and, when the
 * outcome is `send-failed`, the `error` that says why.
 *
 *   ```ts
 *   const sent = await EmailVerification.send(context.auth.userOrFail());
 *
 *   if (sent.outcome === VerificationSendOutcome.SendFailed)
 *   {
 *       throw sent.error;
 *   }
 *   ```
 *
 * The error's `cause` is what the mailer threw, and its message ends
 * with the mail server's own answer, which can name the user's address:
 * it is for the server's logs, never for a response.
 */
export type VerificationSendReport =
    | { readonly outcome: Exclude<VerificationSendOutcome, typeof VerificationSendOutcome.SendFailed> }
    | { readonly outcome: typeof VerificationSendOutcome.SendFailed; readonly error: AuthMailNotSentError };
