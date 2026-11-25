/**
 * Why a mail that could be sent cannot be queued, which an
 * `UnqueueableMailError` names:
 *
 * - `PropsNotPlainData`: the mail class's props hold something the queue
 *   cannot store, such as a class instance or bytes.
 * - `InlineHtmlBody`: an inline mail has an HTML body. The queue stores
 *   an inline mail as its subject and text, and a view cannot be stored.
 * - `InlineAttachments`: an inline mail has attachments, which cannot be
 *   stored either.
 * - `InlineNoTextBody`: an inline mail has no text body, which is all of
 *   an inline mail's content the queue stores.
 */
export const UnqueueableMailReason = {
    PropsNotPlainData: "props-not-plain-data",
    InlineHtmlBody: "inline-html-body",
    InlineAttachments: "inline-attachments",
    InlineNoTextBody: "inline-no-text-body",
} as const;

export type UnqueueableMailReason = typeof UnqueueableMailReason[keyof typeof UnqueueableMailReason];
