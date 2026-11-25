/**
 * Where an attachment's content is: a file on the local disk, read when
 * the mail is sent, or bytes the application already holds.
 */
export type MailAttachmentSource =
    | { readonly kind: "path"; readonly path: string }
    | { readonly kind: "bytes"; readonly bytes: Uint8Array };
