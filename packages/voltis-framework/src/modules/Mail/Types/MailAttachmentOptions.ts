/**
 * What `MailAttachment.fromPath()` may be told about a file. Each is read
 * from the file when it is left out.
 */
export type MailAttachmentOptions = {
    /** The name the recipient sees. The file's own name when it is left out. */
    readonly name?: string;

    /** The file's media type, such as `application/pdf`. Read from the file's extension when it is left out. */
    readonly mediaType?: string;

    /**
     * `true` reads the file even when its path is outside the
     * application's root folder. Left out, such a path is refused.
     */
    readonly allowOutsideApplicationRoot?: boolean;
};
