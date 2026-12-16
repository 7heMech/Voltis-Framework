import type { MailFilePlacement } from "#voltis/modules/Mail/Enums/MailFilePlacement";

/** A file a mail view embedded: the path it gave, where it may be read from, and the id the email carries it under. */
export type EmbeddedFile = {
    readonly path: string;
    readonly placement: MailFilePlacement;
    readonly contentId: string;
};
