import { SlotPosition } from "@voltis/modules/View/Enums/SlotPosition";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplateScannerState } from "@voltis/modules/View/Enums/TemplateScannerState";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { UnhandledTemplateStateError } from "@voltis/modules/View/Errors/UnhandledTemplateStateError";
import { UrlSchemeGuard } from "@voltis/modules/View/Escaping/UrlSchemeGuard";
import type { CompiledTemplate, TemplateOperation, UrlValuePart } from "@voltis/modules/View/Types/CompiledTemplate";

/**
 * Turns the text of one template into the steps that render it.
 *
 * It walks the text a template wrote, character by character, keeping
 * track of where in the HTML it is: between tags, in a tag's name, in an
 * attribute's name or value, in a comment, in a `<script>` or `<style>`
 * block. Each `${…}` is met in one of those places, and the place
 * decides what happens to it:
 *
 * - between tags, in a `<title>` or a `<textarea>`, and in a quoted
 *   attribute value, it becomes a step that writes the value escaped;
 * - in a quoted URL attribute, the whole attribute value becomes one
 *   step, so the URL is checked as the browser will read it, whichever
 *   parts of it are values;
 * - between a tag's attributes, it becomes a step that writes a set of
 *   attributes;
 * - anywhere else it is refused with a `TemplatePositionError`: no
 *   escaping makes a value safe in an unquoted attribute, a script or
 *   style block, a comment, a name, or an attribute the browser runs
 *   or reads as HTML.
 *
 * It also marks where a `nonce` attribute belongs: just after the name
 * of every `<script>` and `<style>` tag, and of a `<link>` that loads a
 * stylesheet or preloads a module, unless the tag already carries one.
 *
 * It is not an HTML parser: it does not build a tree or check that tags
 * match. It follows enough of the tokeniser's rules to know what each
 * `${…}` would be written into. Where it cannot follow the browser
 * exactly it errs towards refusing: a `${…}` it places must be one the
 * browser reads in the same place.
 */
export class TemplateCompiler
{
    // How much of the text before a `${…}` an error message quotes.
    private static readonly NEARBY_TEXT_LENGTH: number = 40;

    private static readonly SLOT_MARKER: string = "${…}";

    // Space, tab, line feed, form feed and carriage return: HTML's
    // whitespace, built from code points so no control character is
    // written in this file.
    private static readonly WHITESPACE: ReadonlySet<string> = new Set<string>([
        " ",
        String.fromCharCode(9),
        String.fromCharCode(10),
        String.fromCharCode(12),
        String.fromCharCode(13),
    ]);

    private static readonly LETTER: RegExp = /^[a-zA-Z]$/;

    // Tags whose content is read as text up to the matching end tag: no
    // value is written inside the first pair, and a value inside the
    // second is plain text.
    private static readonly RAW_TEXT_TAGS: ReadonlySet<string> = new Set<string>(["script", "style"]);
    private static readonly ESCAPABLE_TEXT_TAGS: ReadonlySet<string> = new Set<string>(["title", "textarea"]);

    // SVG elements that set an attribute of another element, a link's
    // address among them, from their own attributes.
    private static readonly ANIMATION_TAGS: ReadonlySet<string> = new Set<string>([
        "set",
        "animate",
        "animatetransform",
        "animatemotion",
    ]);

    private static readonly NONCE_BEARING_LINK_RELATIONS: ReadonlySet<string> = new Set<string>([
        "stylesheet",
        "modulepreload",
    ]);

    private readonly origin: string;
    private readonly operations: TemplateOperation[] = [];
    private state: TemplateScannerState = TemplateScannerState.Text;
    private staticText: string = "";
    private recentText: string = "";

    private tagName: string = "";
    private nonceOperationIndex: number | null = null;
    private tagHasNonceAttribute: boolean = false;
    private linkRelation: string | null = null;
    private linkRelationHasSlot: boolean = false;
    private closingTagName: string = "";
    // Whether a "<" has been written in the <title> or <textarea> the
    // walk is inside.
    private textElementHoldsLessThan: boolean = false;
    // Where the walk is in a <script> block's "<!--" … "-->" section: a
    // "<script" inside one hides the next "</script>" from the browser.
    private scriptTextIsEscaped: boolean = false;
    private scriptTextIsDoubleEscaped: boolean = false;
    private tagSlotAwaitsSeparator: boolean = false;

    private attributeName: string = "";
    private attributeValueText: string = "";
    private attributeValueHasSlot: boolean = false;

    // Non-null while the walk is inside a quoted URL attribute's value:
    // the value's parts so far, and the text since its last part.
    private urlValueParts: UrlValuePart[] | null = null;
    private urlValueText: string = "";
    private urlValueNearbyText: string = "";

    private constructor(origin: string)
    {
        this.origin = origin;
    }

    /**
     * Compile one template's text. `origin` names where the template is,
     * for messages: `CartView.render`, or `a template` when no view is
     * being rendered.
     */
    public static compile(strings: TemplateStringsArray, origin: string): CompiledTemplate
    {
        return new TemplateCompiler(origin).compileStrings(strings);
    }

    private compileStrings(strings: TemplateStringsArray): CompiledTemplate
    {
        const lastIndex = strings.length - 1;

        for (let stringIndex = 0; stringIndex <= lastIndex; stringIndex += 1)
        {
            const text = strings[stringIndex];

            // JavaScript leaves a tagged template's text undefined when it
            // holds an escape sequence it cannot read.
            if (text === undefined)
            {
                throw this.refusal(TemplatePositionReason.InvalidEscapeSequence);
            }

            this.readText(text);

            if (stringIndex < lastIndex)
            {
                this.placeSlot(stringIndex);
            }
        }

        return this.finish();
    }

    private readText(text: string): void
    {
        for (let index = 0; index < text.length; index += 1)
        {
            const character = text[index] as string;

            if (this.state === TemplateScannerState.RawText || this.state === TemplateScannerState.EscapableText)
            {
                if (this.endsRawOrEscapableText(text, index) === false)
                {
                    if (character === "<" && this.state === TemplateScannerState.EscapableText)
                    {
                        this.textElementHoldsLessThan = true;
                    }

                    this.keep(character);
                    continue;
                }

                // The end tag is read by the ordinary tag states.
                this.state = TemplateScannerState.Text;
            }

            this.readCharacter(character);
        }
    }

    private readCharacter(character: string): void
    {
        switch (this.state)
        {
            case TemplateScannerState.Text:
                this.readInText(character);
                break;

            case TemplateScannerState.TagOpen:
                this.readAfterTagOpen(character);
                break;

            case TemplateScannerState.TagName:
                this.readInTagName(character);
                break;

            case TemplateScannerState.EndTagOpen:
                this.readAfterEndTagOpen(character);
                break;

            case TemplateScannerState.EndTagName:
                this.readInEndTag(character);
                break;

            case TemplateScannerState.BeforeAttributeName:
                this.readBeforeAttributeName(character);
                break;

            case TemplateScannerState.AttributeName:
                this.readInAttributeName(character);
                break;

            case TemplateScannerState.AfterAttributeName:
                this.readAfterAttributeName(character);
                break;

            case TemplateScannerState.BeforeAttributeValue:
                this.readBeforeAttributeValue(character);
                break;

            case TemplateScannerState.AttributeValueDoubleQuoted:
                this.readInQuotedAttributeValue(character, "\"");
                break;

            case TemplateScannerState.AttributeValueSingleQuoted:
                this.readInQuotedAttributeValue(character, "'");
                break;

            case TemplateScannerState.AttributeValueUnquoted:
                this.readInUnquotedAttributeValue(character);
                break;

            case TemplateScannerState.SelfClosingStartTag:
                this.readInSelfClosingStartTag(character);
                break;

            case TemplateScannerState.MarkupDeclarationOpen:
            case TemplateScannerState.CommentStartDash:
            case TemplateScannerState.Comment:
            case TemplateScannerState.CommentEndDash:
            case TemplateScannerState.CommentEnd:
            case TemplateScannerState.BogusComment:
                this.readInCommentOrDeclaration(character);
                break;

            case TemplateScannerState.RawText:
            case TemplateScannerState.EscapableText:
                // readText() keeps these characters itself and never sends
                // one here.
                this.keep(character);
                break;

            default:
                throw this.unhandledState(this.state);
        }
    }

    private readInText(character: string): void
    {
        if (character === "<")
        {
            this.state = TemplateScannerState.TagOpen;
        }

        this.keep(character);
    }

    private readAfterTagOpen(character: string): void
    {
        if (character === "!")
        {
            this.state = TemplateScannerState.MarkupDeclarationOpen;
        }
        else if (character === "/")
        {
            this.state = TemplateScannerState.EndTagOpen;
        }
        else if (character === "?")
        {
            this.state = TemplateScannerState.BogusComment;
        }
        else if (TemplateCompiler.LETTER.test(character))
        {
            this.beginStartTag(character);
        }
        else if (character === "<")
        {
            // The first "<" was text; this one may open a tag.
            this.state = TemplateScannerState.TagOpen;
        }
        else
        {
            // A "<" not followed by a name is text.
            this.state = TemplateScannerState.Text;
        }

        this.keep(character);
    }

    private readInTagName(character: string): void
    {
        if (TemplateCompiler.WHITESPACE.has(character))
        {
            this.endTagName();
            this.state = TemplateScannerState.BeforeAttributeName;
        }
        else if (character === "/")
        {
            this.endTagName();
            this.state = TemplateScannerState.SelfClosingStartTag;
        }
        else if (character === ">")
        {
            this.endTagName();
            this.endStartTag();
        }
        else
        {
            this.tagName += character.toLowerCase();
        }

        this.keep(character);
    }

    private readAfterEndTagOpen(character: string): void
    {
        if (TemplateCompiler.LETTER.test(character))
        {
            this.state = TemplateScannerState.EndTagName;
        }
        else if (character === ">")
        {
            this.state = TemplateScannerState.Text;
        }
        else
        {
            this.state = TemplateScannerState.BogusComment;
        }

        this.keep(character);
    }

    private readInEndTag(character: string): void
    {
        if (character === ">")
        {
            this.state = TemplateScannerState.Text;
        }

        this.keep(character);
    }

    private readBeforeAttributeName(character: string): void
    {
        this.requireSeparatorAfterTagSlot(character);

        // Whitespace changes nothing: the walk stays between attributes.
        if (character === "/")
        {
            this.state = TemplateScannerState.SelfClosingStartTag;
        }
        else if (character === ">")
        {
            this.endStartTag();
        }
        else if (TemplateCompiler.WHITESPACE.has(character) === false)
        {
            this.beginAttribute(character);
        }

        this.keep(character);
    }

    private readInAttributeName(character: string): void
    {
        if (TemplateCompiler.WHITESPACE.has(character))
        {
            this.state = TemplateScannerState.AfterAttributeName;
        }
        else if (character === "=")
        {
            this.state = TemplateScannerState.BeforeAttributeValue;
        }
        else if (character === "/")
        {
            this.endAttribute();
            this.state = TemplateScannerState.SelfClosingStartTag;
        }
        else if (character === ">")
        {
            this.endAttribute();
            this.endStartTag();
        }
        else
        {
            this.attributeName += character.toLowerCase();
        }

        this.keep(character);
    }

    private readAfterAttributeName(character: string): void
    {
        // Whitespace changes nothing: the walk stays after the name, where
        // an "=" may still follow.
        if (character === "=")
        {
            this.state = TemplateScannerState.BeforeAttributeValue;
        }
        else if (character === "/")
        {
            this.endAttribute();
            this.state = TemplateScannerState.SelfClosingStartTag;
        }
        else if (character === ">")
        {
            this.endAttribute();
            this.endStartTag();
        }
        else if (TemplateCompiler.WHITESPACE.has(character) === false)
        {
            // The attribute had no value; this is the next one's name.
            this.endAttribute();
            this.beginAttribute(character);
        }

        this.keep(character);
    }

    private readBeforeAttributeValue(character: string): void
    {
        if (TemplateCompiler.WHITESPACE.has(character))
        {
            this.keep(character);
        }
        else if (character === "\"" || character === "'")
        {
            this.keep(character);
            this.beginQuotedAttributeValue(character);
        }
        else if (character === ">")
        {
            this.endAttribute();
            this.endStartTag();
            this.keep(character);
        }
        else
        {
            this.state = TemplateScannerState.AttributeValueUnquoted;
            this.attributeValueText += character;
            this.keep(character);
        }
    }

    private readInQuotedAttributeValue(character: string, quote: string): void
    {
        if (character === quote)
        {
            this.endQuotedAttributeValue();
            this.endAttribute();
            this.state = TemplateScannerState.BeforeAttributeName;
            this.keep(character);
            return;
        }

        this.attributeValueText += character;

        if (this.urlValueParts === null)
        {
            this.keep(character);
        }
        else
        {
            this.urlValueText += character;
            this.remember(character);
        }
    }

    private readInUnquotedAttributeValue(character: string): void
    {
        if (TemplateCompiler.WHITESPACE.has(character))
        {
            this.endAttribute();
            this.state = TemplateScannerState.BeforeAttributeName;
        }
        else if (character === ">")
        {
            this.endAttribute();
            this.endStartTag();
        }
        else
        {
            this.attributeValueText += character;
        }

        this.keep(character);
    }

    private readInSelfClosingStartTag(character: string): void
    {
        if (character === ">")
        {
            this.endStartTag();
        }
        else if (TemplateCompiler.WHITESPACE.has(character))
        {
            this.state = TemplateScannerState.BeforeAttributeName;
        }
        else
        {
            // The "/" was not the end of the tag; an attribute follows.
            this.beginAttribute(character);
        }

        this.keep(character);
    }

    private readInCommentOrDeclaration(character: string): void
    {
        if (this.state === TemplateScannerState.MarkupDeclarationOpen)
        {
            // After "<!": a second "-" makes it a comment, and anything
            // else, such as a doctype, runs to the next ">".
            this.state = character === "-"
                ? TemplateScannerState.CommentStartDash
                : this.declarationStateAfter(character);
        }
        else if (this.state === TemplateScannerState.CommentStartDash)
        {
            this.state = character === "-"
                ? TemplateScannerState.Comment
                : this.declarationStateAfter(character);
        }
        else if (this.state === TemplateScannerState.Comment)
        {
            if (character === "-")
            {
                this.state = TemplateScannerState.CommentEndDash;
            }
        }
        else if (this.state === TemplateScannerState.CommentEndDash)
        {
            this.state = character === "-" ? TemplateScannerState.CommentEnd : TemplateScannerState.Comment;
        }
        else if (this.state === TemplateScannerState.CommentEnd)
        {
            if (character === ">")
            {
                this.state = TemplateScannerState.Text;
            }
            else if (character !== "-")
            {
                this.state = TemplateScannerState.Comment;
            }
        }
        else if (character === ">")
        {
            this.state = TemplateScannerState.Text;
        }

        this.keep(character);
    }

    private declarationStateAfter(character: string): TemplateScannerState
    {
        return character === ">" ? TemplateScannerState.Text : TemplateScannerState.BogusComment;
    }

    private beginStartTag(firstCharacter: string): void
    {
        this.state = TemplateScannerState.TagName;
        this.tagName = firstCharacter.toLowerCase();
        this.nonceOperationIndex = null;
        this.tagHasNonceAttribute = false;
        this.linkRelation = null;
        this.linkRelationHasSlot = false;
    }

    /**
     * The tag's name is complete and the character after it has not been
     * kept yet, so this is the place a `nonce` attribute would go. A tag
     * that may need one gets an empty step here, which `endStartTag()`
     * turns into the nonce step once the whole tag has been read.
     */
    private endTagName(): void
    {
        if (TemplateCompiler.RAW_TEXT_TAGS.has(this.tagName) || this.tagName === "link")
        {
            this.flushStaticText();
            this.nonceOperationIndex = this.operations.length;
            this.operations.push({ kind: "static", text: "" });
        }
    }

    private endStartTag(): void
    {
        if (this.nonceOperationIndex !== null && this.tagNeedsNonce())
        {
            this.operations[this.nonceOperationIndex] = { kind: "nonce" };
        }

        this.nonceOperationIndex = null;

        if (TemplateCompiler.RAW_TEXT_TAGS.has(this.tagName))
        {
            this.state = TemplateScannerState.RawText;
            this.closingTagName = this.tagName;
            this.scriptTextIsEscaped = false;
            this.scriptTextIsDoubleEscaped = false;
        }
        else if (TemplateCompiler.ESCAPABLE_TEXT_TAGS.has(this.tagName))
        {
            this.state = TemplateScannerState.EscapableText;
            this.closingTagName = this.tagName;
            this.textElementHoldsLessThan = false;
        }
        else
        {
            this.state = TemplateScannerState.Text;
        }
    }

    private tagNeedsNonce(): boolean
    {
        if (this.tagHasNonceAttribute)
        {
            return false;
        }

        if (this.tagName !== "link")
        {
            return true;
        }

        // A link whose relation is a value cannot be judged here, and one
        // that loads neither a stylesheet nor a module needs no nonce.
        if (this.linkRelation === null || this.linkRelationHasSlot)
        {
            return false;
        }

        return this.linkRelation
            .toLowerCase()
            .split(/\s+/)
            .some((relation) => TemplateCompiler.NONCE_BEARING_LINK_RELATIONS.has(relation));
    }

    private beginAttribute(firstCharacter: string): void
    {
        this.state = TemplateScannerState.AttributeName;
        this.attributeName = firstCharacter.toLowerCase();
        this.attributeValueText = "";
        this.attributeValueHasSlot = false;
    }

    private endAttribute(): void
    {
        if (this.attributeName === "nonce")
        {
            this.tagHasNonceAttribute = true;
        }
        else if (this.attributeName === "rel" && this.linkRelation === null)
        {
            // Only a tag's first `rel` is recorded: a browser keeps the
            // first of an attribute written twice and ignores the rest.
            this.linkRelation = this.attributeValueText;
            this.linkRelationHasSlot = this.attributeValueHasSlot;
        }

        this.attributeName = "";
        this.attributeValueText = "";
        this.attributeValueHasSlot = false;
    }

    private beginQuotedAttributeValue(quote: string): void
    {
        this.state = quote === "\""
            ? TemplateScannerState.AttributeValueDoubleQuoted
            : TemplateScannerState.AttributeValueSingleQuoted;

        if (UrlSchemeGuard.isUrlAttribute(this.attributeName))
        {
            this.flushStaticText();
            this.urlValueParts = [];
            this.urlValueText = "";
        }
    }

    private endQuotedAttributeValue(): void
    {
        if (this.urlValueParts === null)
        {
            return;
        }

        if (this.urlValueParts.length === 0)
        {
            // The URL holds no value, so it is the template's own text.
            this.staticText += this.urlValueText;
        }
        else
        {
            if (this.urlValueText !== "")
            {
                this.urlValueParts.push({ kind: "static", text: this.urlValueText });
            }

            this.operations.push({
                kind: "url-value",
                attributeName: this.attributeName,
                parts: this.urlValueParts,
                nearbyText: this.urlValueNearbyText,
            });
        }

        this.urlValueParts = null;
        this.urlValueText = "";
    }

    private placeSlot(slotIndex: number): void
    {
        switch (this.state)
        {
            case TemplateScannerState.Text:
                this.placeSlotOperation(slotIndex, SlotPosition.Text);
                break;

            case TemplateScannerState.EscapableText:
                this.placeSlotInTextElement(slotIndex);
                break;

            case TemplateScannerState.AttributeValueDoubleQuoted:
            case TemplateScannerState.AttributeValueSingleQuoted:
                this.placeSlotInQuotedAttributeValue(slotIndex);
                break;

            case TemplateScannerState.AfterAttributeName:
                this.endAttribute();
                this.state = TemplateScannerState.BeforeAttributeName;
                this.placeTagSlot(slotIndex);
                break;

            case TemplateScannerState.BeforeAttributeName:
                this.placeTagSlot(slotIndex);
                break;

            case TemplateScannerState.BeforeAttributeValue:
            case TemplateScannerState.AttributeValueUnquoted:
                throw this.refusal(TemplatePositionReason.UnquotedAttribute);

            case TemplateScannerState.TagOpen:
            case TemplateScannerState.TagName:
            case TemplateScannerState.EndTagOpen:
            case TemplateScannerState.EndTagName:
            case TemplateScannerState.SelfClosingStartTag:
                throw this.refusal(TemplatePositionReason.TagName);

            case TemplateScannerState.AttributeName:
                throw this.refusal(TemplatePositionReason.AttributeName);

            case TemplateScannerState.RawText:
                throw this.refusal(
                    this.closingTagName === "style"
                        ? TemplatePositionReason.InsideStyle
                        : TemplatePositionReason.InsideScript
                );

            case TemplateScannerState.MarkupDeclarationOpen:
            case TemplateScannerState.CommentStartDash:
            case TemplateScannerState.Comment:
            case TemplateScannerState.CommentEndDash:
            case TemplateScannerState.CommentEnd:
            case TemplateScannerState.BogusComment:
                throw this.refusal(TemplatePositionReason.InsideComment);

            default:
                throw this.unhandledState(this.state);
        }

        this.remember(TemplateCompiler.SLOT_MARKER);
    }

    private placeSlotInQuotedAttributeValue(slotIndex: number): void
    {
        if (this.attributeName.startsWith("on"))
        {
            throw this.refusal(TemplatePositionReason.EventHandlerAttribute);
        }
        else if (this.attributeName === "style")
        {
            throw this.refusal(TemplatePositionReason.StyleAttribute);
        }
        else if (this.attributeName === "srcset" || this.attributeName === "imagesrcset")
        {
            throw this.refusal(TemplatePositionReason.SrcsetAttribute);
        }
        else if (this.attributeName === "srcdoc")
        {
            throw this.refusal(TemplatePositionReason.SrcdocAttribute);
        }
        else if (TemplateCompiler.ANIMATION_TAGS.has(this.tagName))
        {
            throw this.refusal(TemplatePositionReason.AnimationAttribute);
        }

        this.attributeValueHasSlot = true;

        if (this.urlValueParts === null)
        {
            this.placeSlotOperation(slotIndex, SlotPosition.AttributeValue);
            return;
        }

        if (this.urlValueParts.length === 0)
        {
            this.urlValueNearbyText = this.recentText;
        }

        if (this.urlValueText !== "")
        {
            this.urlValueParts.push({ kind: "static", text: this.urlValueText });
            this.urlValueText = "";
        }

        this.urlValueParts.push({ kind: "slot", slotIndex: slotIndex });
    }

    /**
     * A value inside a `<title>` or a `<textarea>` is text. One that
     * follows a "<" written in the element is refused, for two reasons:
     * the value could finish an end tag the template began, closing the
     * element where the walk still takes itself to be inside it; and
     * inside `<svg>` a `<title>` holds real tags, so what follows the "<"
     * may be a tag whose attributes this walk is not reading.
     */
    private placeSlotInTextElement(slotIndex: number): void
    {
        if (this.textElementHoldsLessThan)
        {
            throw this.refusal(TemplatePositionReason.AfterLessThanInTextElement);
        }

        this.placeSlotOperation(slotIndex, SlotPosition.PlainText);
    }

    private placeTagSlot(slotIndex: number): void
    {
        this.placeSlotOperation(slotIndex, SlotPosition.TagAttributes);
        this.tagSlotAwaitsSeparator = true;
    }

    private placeSlotOperation(slotIndex: number, position: SlotPosition): void
    {
        this.flushStaticText();
        this.operations.push({
            kind: "slot",
            slotIndex: slotIndex,
            position: position,
            nearbyText: this.recentText,
        });
    }

    /**
     * A set of attributes written between a tag's attributes must not run
     * into the text after it: `<a ${attributes}href="…">` would join the
     * last attribute written to `href`.
     */
    private requireSeparatorAfterTagSlot(character: string): void
    {
        if (this.tagSlotAwaitsSeparator === false)
        {
            return;
        }

        this.tagSlotAwaitsSeparator = false;

        if (TemplateCompiler.WHITESPACE.has(character) === false && character !== "/" && character !== ">")
        {
            throw this.refusal(TemplatePositionReason.TagSlotNotSeparated);
        }
    }

    private finish(): CompiledTemplate
    {
        if (this.state !== TemplateScannerState.Text || this.urlValueParts !== null)
        {
            throw this.refusal(TemplatePositionReason.UnterminatedTemplate);
        }

        this.flushStaticText();

        // The empty steps are the nonce places of tags that turned out to
        // need none.
        const operations = this.operations.filter((operation) => operation.kind !== "static" || operation.text !== "");

        return { operations: operations };
    }

    /**
     * Whether the end tag of the `<script>`, `<style>`, `<title>` or
     * `<textarea>` the walk is inside begins at `index`.
     *
     * A script block needs more than the look for `</script>`: between a
     * `<!--` and its `-->`, a `<script` makes the browser read the next
     * `</script>` as script text, not as the end of the block. Ending the
     * block there would place a later `${…}` between tags when the
     * browser still reads it as script.
     */
    private endsRawOrEscapableText(text: string, index: number): boolean
    {
        if (this.state === TemplateScannerState.RawText && this.closingTagName === "script")
        {
            const endTagIsHidden = this.scriptTextIsDoubleEscaped;

            this.followScriptEscapes(text, index);

            if (endTagIsHidden)
            {
                return false;
            }
        }

        return TemplateCompiler.startsNamedTag(text, index, "</", this.closingTagName);
    }

    private followScriptEscapes(text: string, index: number): void
    {
        if (text.startsWith("-->", index))
        {
            this.scriptTextIsEscaped = false;
            this.scriptTextIsDoubleEscaped = false;
        }
        else if (text.startsWith("<!--", index))
        {
            this.scriptTextIsEscaped = true;
        }
        else if (this.scriptTextIsDoubleEscaped)
        {
            if (TemplateCompiler.startsNamedTag(text, index, "</", "script"))
            {
                this.scriptTextIsDoubleEscaped = false;
            }
        }
        else if (this.scriptTextIsEscaped && TemplateCompiler.startsNamedTag(text, index, "<", "script"))
        {
            this.scriptTextIsDoubleEscaped = true;
        }
    }

    /**
     * Whether `opening` and then `tagName`, in either case, begin at
     * `index`, with the name ended by whitespace, "/" or ">": what the
     * browser takes as that tag and not as a longer name.
     */
    private static startsNamedTag(text: string, index: number, opening: string, tagName: string): boolean
    {
        if (text.startsWith(opening, index) === false)
        {
            return false;
        }

        const nameStart = index + opening.length;
        const nameEnd = nameStart + tagName.length;
        const characterAfterName = text[nameEnd];

        if (text.slice(nameStart, nameEnd).toLowerCase() !== tagName || characterAfterName === undefined)
        {
            return false;
        }

        return TemplateCompiler.WHITESPACE.has(characterAfterName)
            || characterAfterName === "/"
            || characterAfterName === ">";
    }

    private keep(character: string): void
    {
        this.staticText += character;
        this.remember(character);
    }

    private remember(text: string): void
    {
        this.recentText = (this.recentText + text).slice(-TemplateCompiler.NEARBY_TEXT_LENGTH);
    }

    private flushStaticText(): void
    {
        if (this.staticText !== "")
        {
            this.operations.push({ kind: "static", text: this.staticText });
            this.staticText = "";
        }
    }

    /**
     * The error for a state a switch over the states has no case for.
     * The parameter is typed `never`, so a state added without a case in
     * every such switch fails the type check at the call; the throw is
     * what happens if one is reached all the same.
     */
    private unhandledState(state: never): UnhandledTemplateStateError
    {
        return new UnhandledTemplateStateError(String(state), this.origin);
    }

    private refusal(reason: TemplatePositionReason): TemplatePositionError
    {
        return new TemplatePositionError(reason, this.origin, this.recentText);
    }
}
