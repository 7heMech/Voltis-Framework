/** What `embed()` may be told about the file it carries. */
export type MailEmbedOptions = {
    /**
     * `true` reads the file even when its path is outside the
     * application's root folder. Left out, such a path is refused.
     */
    readonly allowOutsideApplicationRoot?: boolean;
};
