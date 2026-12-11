import type { EmailChangeRequestOutcome } from "#voltis/modules/Auth/Enums/EmailChangeRequestOutcome";
import type { AuthMailNotSentError } from "#voltis/modules/Auth/Errors/AuthMailNotSentError";

/**
 * What `context.auth.requestEmailChange()` did: its `outcome`, and,
 * when the outcome is `send-failed`, the `error` that says why.
 *
 *   ```ts
 *   const requested = await context.auth.requestEmailChange({ email, currentPassword });
 *
 *   return context.response.json({ outcome: requested.outcome });
 *   ```
 *
 * The error's `cause` is what the mailer threw, and its message ends
 * with the mail server's own answer, which can name an address: it is
 * for the server's logs, never for a response.
 */
export type EmailChangeRequestReport =
    | { readonly outcome: Exclude<EmailChangeRequestOutcome, typeof EmailChangeRequestOutcome.SendFailed> }
    | { readonly outcome: typeof EmailChangeRequestOutcome.SendFailed; readonly error: AuthMailNotSentError };
