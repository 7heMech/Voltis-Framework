/**
 * What `MailAttachment.fromBytes()` must be told about content held in
 * memory, which has no file to read either from.
 */
export type MailBytesAttachmentOptions = {
    /** The name the recipient sees, such as `report.csv`. */
    readonly name: string;

    /** The content's media type, such as `text/csv`. */
    readonly mediaType: string;
};
