/** A file a mail view embedded: the path it gave, and the id the email carries the file under. */
export type EmbeddedFile = {
    readonly path: string;
    readonly contentId: string;
};
