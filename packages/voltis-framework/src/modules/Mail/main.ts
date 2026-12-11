// ---------------------------------------------------------------------------
// Mail module public API — `voltis/mail`
// ---------------------------------------------------------------------------
//
// Sending email: a mail class or an inline mail, addressed with
// `Mail.to(...)` and sent through a mailer `config/mail.ts` declares.

// Sends mail from code with no constructor to inject through, and its
// function twin
export { Mail } from "#voltis/modules/Mail/Mail";
export { mail } from "#voltis/modules/Mail/Helpers/mail";

// Sends mail from a class that is wired: inject it into a handler, a
// listener or a job
export { MailManager } from "#voltis/modules/Mail/MailManager";

// The base of a mail class: one kind of email the application sends
export { MailMessage } from "#voltis/modules/Mail/MailMessage";

// The base of a mail view: an email's HTML body, written with `html`
export { MailView } from "#voltis/modules/Mail/MailView";

// The template tag for a plain-text body
export { text } from "#voltis/modules/Mail/Helpers/text";

// A file a mail carries, returned from a mail class's `attachments()`
export { MailAttachment } from "#voltis/modules/Mail/MailAttachment";
export type { MailAttachmentOptions } from "#voltis/modules/Mail/Types/MailAttachmentOptions";
export type { MailBytesAttachmentOptions } from "#voltis/modules/Mail/Types/MailBytesAttachmentOptions";
export type { MailEmbedOptions } from "#voltis/modules/Mail/Types/MailEmbedOptions";

// What became of a mail, to listen to in a module's `events()` hook
export { MailSentEvent } from "#voltis/modules/Mail/Events/MailSentEvent";
export { MailFailedEvent } from "#voltis/modules/Mail/Events/MailFailedEvent";
export { MailFailureReason } from "#voltis/modules/Mail/Enums/MailFailureReason";
export type { MailRecipientLists } from "#voltis/modules/Mail/Types/MailRecipientLists";

// What `Mail.to()` and `Mail.mailer()` return. Types only: application
// code is handed one and never builds one
export type { PendingMail } from "#voltis/modules/Mail/PendingMail";
export type { Mailer } from "#voltis/modules/Mail/Mailer";

// What a send takes and resolves with
export type { MailAddress } from "#voltis/modules/Mail/Types/MailAddress";
export type { MailAddressInput } from "#voltis/modules/Mail/Types/MailAddressInput";
export type { MailRecipients } from "#voltis/modules/Mail/Types/MailRecipients";
export type { MailHeaders } from "#voltis/modules/Mail/Types/MailHeaders";
export type { MailHtmlBody } from "#voltis/modules/Mail/Types/MailHtmlBody";
export type { InlineMail } from "#voltis/modules/Mail/Types/InlineMail";
export type { SentMail } from "#voltis/modules/Mail/Types/SentMail";

// What `preview()` resolves with
export type { MailPreview } from "#voltis/modules/Mail/Types/MailPreview";
export type { MailPreviewFile } from "#voltis/modules/Mail/Types/MailPreviewFile";
export type { MailHeader } from "#voltis/modules/Mail/Types/MailHeader";

// What `queue()` takes after the mail
export type { MailQueueOptions } from "#voltis/modules/Mail/Types/MailQueueOptions";

// What a mail view's `embed()` returns
export type { EmbeddedContent } from "#voltis/modules/View/EmbeddedContent";

// What a mail view's `styles()` takes and returns
export type { StyleDeclarations } from "#voltis/modules/View/StyleDeclarations";
export type { StyleMap } from "#voltis/modules/View/Types/StyleMap";

// The shape of `config/mail.ts`
export type {
    MailConfigShape,
    MailerConfig,
    SmtpMailerConfig,
    LogMailerConfig,
    MailSenderConfig,
    MailQueueConfig,
    MailHistoryConfig,
} from "#voltis/modules/Mail/Config/MailConfig";
export { MailEncryption } from "#voltis/modules/Mail/Enums/MailEncryption";

// MailError is the family of everything the mail system could not do
export { MailError } from "#voltis/modules/Mail/Errors/MailError";
export { MailConfigMissingError } from "#voltis/modules/Mail/Errors/MailConfigMissingError";
export { MailConfigInvalidError } from "#voltis/modules/Mail/Errors/MailConfigInvalidError";
export { UnknownMailerError } from "#voltis/modules/Mail/Errors/UnknownMailerError";
export { InvalidMailAddressError } from "#voltis/modules/Mail/Errors/InvalidMailAddressError";
export { InvalidMailHeaderError } from "#voltis/modules/Mail/Errors/InvalidMailHeaderError";
export { InvalidMailClassError } from "#voltis/modules/Mail/Errors/InvalidMailClassError";
export { InvalidPlainTextValueError } from "#voltis/modules/Mail/Errors/InvalidPlainTextValueError";
export { MailContentError } from "#voltis/modules/Mail/Errors/MailContentError";
export { MailInTransactionError } from "#voltis/modules/Mail/Errors/MailInTransactionError";
export { MailClosedError } from "#voltis/modules/Mail/Errors/MailClosedError";
export { MailHelperUnavailableError } from "#voltis/modules/Mail/Errors/MailHelperUnavailableError";
export { MailTransportError } from "#voltis/modules/Mail/Errors/MailTransportError";
export { MailRejectedError } from "#voltis/modules/Mail/Errors/MailRejectedError";
export { MailAttachmentError } from "#voltis/modules/Mail/Errors/MailAttachmentError";
export { MailQueueUnavailableError } from "#voltis/modules/Mail/Errors/MailQueueUnavailableError";
export { InvalidMailQueueOptionError } from "#voltis/modules/Mail/Errors/InvalidMailQueueOptionError";
export { UnqueueableMailError } from "#voltis/modules/Mail/Errors/UnqueueableMailError";
export { QueuedMailPayloadError } from "#voltis/modules/Mail/Errors/QueuedMailPayloadError";
export { MailHistoryTableMismatchError } from "#voltis/modules/Mail/Errors/MailHistoryTableMismatchError";
export { MailHistoryTableMissingError } from "#voltis/modules/Mail/Errors/MailHistoryTableMissingError";

// What an error's reason field, and a mail history row's status, can hold.
// Types only: each is a union of string literals an application compares
// against
export type { MailContentProblem } from "#voltis/modules/Mail/Enums/MailContentProblem";
export type { MailAttachmentProblem } from "#voltis/modules/Mail/Enums/MailAttachmentProblem";
export type { InvalidMailClassReason } from "#voltis/modules/Mail/Enums/InvalidMailClassReason";
export type { UnqueueableMailReason } from "#voltis/modules/Mail/Enums/UnqueueableMailReason";
export type { MailHistoryStatus } from "#voltis/modules/Mail/Enums/MailHistoryStatus";
