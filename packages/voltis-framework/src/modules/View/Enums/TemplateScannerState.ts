/**
 * The places the template compiler can be in while it walks a template's
 * own text: a cut-down form of the states an HTML tokeniser moves
 * through, enough to know what a `${…}` at that point would be written
 * into.
 */
export const TemplateScannerState = {
    Text: "text",
    EscapableText: "escapable-text",
    RawText: "raw-text",
    TagOpen: "tag-open",
    TagName: "tag-name",
    EndTagOpen: "end-tag-open",
    EndTagName: "end-tag-name",
    BeforeAttributeName: "before-attribute-name",
    AttributeName: "attribute-name",
    AfterAttributeName: "after-attribute-name",
    BeforeAttributeValue: "before-attribute-value",
    AttributeValueDoubleQuoted: "attribute-value-double-quoted",
    AttributeValueSingleQuoted: "attribute-value-single-quoted",
    AttributeValueUnquoted: "attribute-value-unquoted",
    SelfClosingStartTag: "self-closing-start-tag",
    MarkupDeclarationOpen: "markup-declaration-open",
    MarkupDeclarationDash: "markup-declaration-dash",
    CommentStart: "comment-start",
    CommentStartDash: "comment-start-dash",
    Comment: "comment",
    CommentEndDash: "comment-end-dash",
    CommentEnd: "comment-end",
    CommentEndBang: "comment-end-bang",
    BogusComment: "bogus-comment",
    CdataSection: "cdata-section",
} as const;

export type TemplateScannerState = typeof TemplateScannerState[keyof typeof TemplateScannerState];
