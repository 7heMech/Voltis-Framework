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
    UnterminatedTemplate: "unterminated-template",
    InvalidEscapeSequence: "invalid-escape-sequence",
} as const;

export type TemplatePositionReason = typeof TemplatePositionReason[keyof typeof TemplatePositionReason];
