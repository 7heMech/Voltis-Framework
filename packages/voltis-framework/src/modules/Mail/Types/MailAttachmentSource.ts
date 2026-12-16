import type { MailFilePlacement } from "#voltis/modules/Mail/Enums/MailFilePlacement";

/**
 * Where an attachment's content is: a file on the local disk, read when
 * the mail is sent from where its placement allows, or bytes the
 * application already holds.
 */
export type MailAttachmentSource =
    | { readonly kind: "path"; readonly path: string; readonly placement: MailFilePlacement }
    | { readonly kind: "bytes"; readonly bytes: Uint8Array };
