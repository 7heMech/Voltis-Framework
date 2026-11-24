/**
 * Why a template was refused when it was compiled: each names one place a
 * value may not be written, or one way a template's own text is not a
 * whole piece of HTML.
 */
export const TemplatePositionReason = {
    UnquotedAttribute: "unquoted-attribute",
    InsideScript: "inside-script",
    InsideStyle: "inside-style",
    InsideComment: "inside-comment",
    TagName: "tag-name",
    AttributeName: "attribute-name",
    EventHandlerAttribute: "event-handler-attribute",
    StyleAttribute: "style-attribute",
    SrcsetAttribute: "srcset-attribute",
    SrcdocAttribute: "srcdoc-attribute",
    AnimationAttribute: "animation-attribute",
    ScriptAddress: "script-address",
    LinkAddress: "link-address",
    BaseAddress: "base-address",
    MetaDirective: "meta-directive",
    AttributeSetOnRestrictedTag: "attribute-set-on-restricted-tag",
    AfterLessThanInTextElement: "after-less-than-in-text-element",
    TagSlotNotSeparated: "tag-slot-not-separated",
    InsideRawTextElement: "inside-raw-text-element",
    PlaintextElement: "plaintext-element",
    InsideCdata: "inside-cdata",
    InsideEndTag: "inside-end-tag",
    NoscriptEndInMarkup: "noscript-end-in-markup",
    UnfollowableEndTag: "unfollowable-end-tag",
    MisnestedSvgOrMath: "misnested-svg-or-math",
    LeavesEnclosingForeignContent: "leaves-enclosing-foreign-content",
    AttributeDecidesHowContentIsRead: "attribute-decides-how-content-is-read",
    UnclosedElement: "unclosed-element",
    UnterminatedTemplate: "unterminated-template",
    InvalidEscapeSequence: "invalid-escape-sequence",
} as const;

export type TemplatePositionReason = typeof TemplatePositionReason[keyof typeof TemplatePositionReason];
