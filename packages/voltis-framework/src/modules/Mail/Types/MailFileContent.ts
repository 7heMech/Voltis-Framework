/** A file the Mail module read from the local disk for an email. */
export type MailFileContent = {
    readonly bytes: Uint8Array;

    /** The file's own name, the last part of its path. */
    readonly fileName: string;

    /** The media type its extension names, with no parameters. */
    readonly mediaType: string;
};
