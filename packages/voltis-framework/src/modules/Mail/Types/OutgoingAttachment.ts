/**
 * One file of an email as a driver receives it: its content, never a path
 * to it, since a mail API takes bytes and the framework has already read
 * the file.
 */
export type OutgoingAttachment = {
    /** The name the recipient sees. */
    readonly name: string;

    /** The media type, such as `application/pdf`, with no parameters. */
    readonly mediaType: string;

    readonly content: Uint8Array;

    /**
     * The id the HTML body shows the file by, for an image a mail view
     * embedded, or `null` for an ordinary attachment.
     */
    readonly contentId: string | null;
};
