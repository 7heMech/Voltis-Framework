import type { EmailChangeResendOutcome } from "@voltis/modules/Auth/Enums/EmailChangeResendOutcome";
import type { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";

/**
 * What `context.auth.resendEmailChangeCode()` did: its `outcome`, and,
 * when the outcome is `send-failed`, the `error` that says why.
 *
 *   ```ts
 *   const resent = await context.auth.resendEmailChangeCode();
 *
 *   return context.response.json({ outcome: resent.outcome });
 *   ```
 *
 * The error's `cause` is what the mailer threw, and its message ends
 * with the mail server's own answer, which can name an address: it is
 * for the server's logs, never for a response.
 */
export type EmailChangeResendReport =
    | { readonly outcome: Exclude<EmailChangeResendOutcome, typeof EmailChangeResendOutcome.SendFailed> }
    | { readonly outcome: typeof EmailChangeResendOutcome.SendFailed; readonly error: AuthMailNotSentError };
