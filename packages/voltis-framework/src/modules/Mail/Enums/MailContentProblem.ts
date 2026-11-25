/**
 * What is wrong with a mail that cannot be built, which a
 * `MailContentError` names:
 *
 * - `EmptySubject`: the subject is empty once it is normalised.
 * - `InvalidSubject`: the subject is not text.
 * - `NoBody`: the mail has neither an HTML body nor a text body.
 * - `InvalidHtmlBody`: `html()` gave something that is not a mail view or
 *   an `html` template.
 * - `InvalidTextBody`: `text()` gave something that is not text.
 * - `MalformedText`: a text field holds a lone surrogate, which cannot be
 *   encoded as UTF-8 without changing it.
 * - `NoRecipient`: nobody is named in `to`, `cc` or `bcc`.
 * - `NoSender`: neither the call, the mail nor `mail.from` names a sender.
 * - `InvalidInlineMail`: what was handed to `send()` in place of a mail
 *   class is not an object describing a mail.
 */
export const MailContentProblem = {
    EmptySubject: "empty-subject",
    InvalidSubject: "invalid-subject",
    NoBody: "no-body",
    InvalidHtmlBody: "invalid-html-body",
    InvalidTextBody: "invalid-text-body",
    MalformedText: "malformed-text",
    NoRecipient: "no-recipient",
    NoSender: "no-sender",
    InvalidInlineMail: "invalid-inline-mail",
} as const;

export type MailContentProblem = typeof MailContentProblem[keyof typeof MailContentProblem];
