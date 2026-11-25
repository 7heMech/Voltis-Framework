/**
 * What is wrong with a file a mail carries, which a `MailAttachmentError`
 * names:
 *
 * - `NotAnAttachment`: `attachments()` gave something that is not a list
 *   of `MailAttachment`s.
 * - `InvalidPath`: the path is not text, or is empty.
 * - `Missing`: nothing that can be read is at the path. A directory and a
 *   symbolic link count as nothing.
 * - `ReachedThroughLink`: the path leads through a symbolic link.
 * - `Unreadable`: the file is there, but reading it failed.
 * - `InvalidBytes`: content given in memory is not a `Uint8Array`.
 * - `InvalidName`: the file's name is empty, or holds a line break, a
 *   control character or broken text.
 * - `InvalidMediaType`: the media type is not written as `type/subtype`.
 */
export const MailAttachmentProblem = {
    NotAnAttachment: "not-an-attachment",
    InvalidPath: "invalid-path",
    Missing: "missing",
    ReachedThroughLink: "reached-through-link",
    Unreadable: "unreadable",
    InvalidBytes: "invalid-bytes",
    InvalidName: "invalid-name",
    InvalidMediaType: "invalid-media-type",
} as const;

export type MailAttachmentProblem = typeof MailAttachmentProblem[keyof typeof MailAttachmentProblem];
