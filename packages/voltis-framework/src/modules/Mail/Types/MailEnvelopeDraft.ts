import type { MailAddress } from "@voltis/modules/Mail/Types/MailAddress";

/**
 * Who a send is addressed to, as the call named them: every address
 * already checked. `from` is `null` when the call named no sender, and
 * `replyTo` empty when it named nobody to reply to, in which case the
 * mail's own, then the config's, is used.
 */
export type MailEnvelopeDraft = {
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly bcc: readonly MailAddress[];
    readonly replyTo: readonly MailAddress[];
    readonly from: MailAddress | null;
};
