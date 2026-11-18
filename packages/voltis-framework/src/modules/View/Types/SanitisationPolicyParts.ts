/**
 * Everything one sanitisation policy keeps. A policy is built from these
 * and never changes them: each of its methods makes a new policy from a
 * changed copy.
 */
export type SanitisationPolicyParts = {
    /** The tags kept. */
    readonly allowedTags: ReadonlySet<string>;

    /** The attributes kept on each tag. A tag with no entry keeps none. */
    readonly allowedAttributes: ReadonlyMap<string, ReadonlySet<string>>;

    /** The classes kept on each tag, each a name or a pattern with "*". */
    readonly allowedClasses: ReadonlyMap<string, ReadonlySet<string>>;

    /** Whether an image may carry its own picture as its address. */
    readonly keepsInlineImages: boolean;

    /**
     * The hosts an image may load from. Empty when any host may serve
     * one, which is the case until a policy names some.
     */
    readonly imageHosts: ReadonlySet<string>;

    /** The hosts a frame may load from. Empty when no frame is kept. */
    readonly frameHosts: ReadonlySet<string>;
};
