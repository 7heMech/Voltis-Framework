/** One file a previewed mail would carry, described and not handed over. */
export type MailPreviewFile = {
    /** The name the recipient would see. */
    readonly name: string;

    /** The media type, such as `application/pdf`. */
    readonly mediaType: string;

    readonly sizeInBytes: number;

    /** Whether the HTML body embeds the file, as `embed()` does, and so shows it in place. */
    readonly isEmbedded: boolean;
};
