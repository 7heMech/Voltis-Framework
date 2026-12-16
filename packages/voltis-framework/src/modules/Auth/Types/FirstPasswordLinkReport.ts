import type { FirstPasswordLinkOutcome } from "#voltis/modules/Auth/Enums/FirstPasswordLinkOutcome";
import type { AuthMailNotSentError } from "#voltis/modules/Auth/Errors/AuthMailNotSentError";

/**
 * What `Passwords.sendFirstPasswordLink()` did: its `outcome`, and,
 * when the outcome is `send-failed`, the `error` that says why.
 *
 *   ```ts
 *   const sent = await Passwords.sendFirstPasswordLink(userId);
 *
 *   if (sent.outcome === FirstPasswordLinkOutcome.SendFailed)
 *   {
 *       throw sent.error;
 *   }
 *   ```
 *
 * The error's `cause` is what the mailer threw, and its message ends
 * with the mail server's own answer, which can name the user's address:
 * it is for the server's logs, never for a response.
 */
export type FirstPasswordLinkReport =
    | { readonly outcome: Exclude<FirstPasswordLinkOutcome, typeof FirstPasswordLinkOutcome.SendFailed> }
    | { readonly outcome: typeof FirstPasswordLinkOutcome.SendFailed; readonly error: AuthMailNotSentError };
