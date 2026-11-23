import { SlotPosition } from "@voltis/modules/View/Enums/SlotPosition";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplateScannerState } from "@voltis/modules/View/Enums/TemplateScannerState";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { UnhandledTemplateStateError } from "@voltis/modules/View/Errors/UnhandledTemplateStateError";
import { UnsafeAttributeNames } from "@voltis/modules/View/Escaping/UnsafeAttributeNames";
import { UrlSchemeGuard } from "@voltis/modules/View/Escaping/UrlSchemeGuard";
import type { CompiledTemplate, TemplateOperation, UrlValuePart } from "@voltis/modules/View/Types/CompiledTemplate";
import type { TagAttributeRecord } from "@voltis/modules/View/Types/TagAttributeRecord";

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
 *   or reads as HTML. The same goes for the address a `<script>`, a
 *   stylesheet or module `<link>` or a `<base>` loads from, and for a
 *   `<meta>` that instructs the browser: an allowed scheme does not
 *   make a visitor's address safe to load code from.
 *
 * It also marks where a `nonce` attribute belongs: just after the name
 * of every `<script>` and `<style>` tag, and of a `<link>` that loads a
 * stylesheet or preloads a module, unless the tag already carries one.
 *
 * It is not an HTML parser: it does not build a tree or check that tags
 * match. It follows enough of the tokeniser's rules to know what each
 * `${…}` would be written into. Where it cannot follow the browser
 * exactly it errs towards refusing: a `${…}` it places must be one the
 * browser reads in the same place. A tag's attributes are read as a
 * browser reads them: of an attribute written twice, the first counts.
 *
 * The walk reads every character to know where it is, but copies none:
 * it notes where a run of the template's own text begins and takes the
 * whole run in one slice when the run ends.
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

    // Tags whose attributes decide what the browser loads, runs or does
    // with the page. A set of attributes is never written into one, since
    // the set could name any attribute; the SVG animation elements above
    // are refused the same way.
    private static readonly TAGS_WITHOUT_ATTRIBUTE_SETS: ReadonlySet<string> = new Set<string>([
        "script",
        "style",
        "link",
        "base",
        "meta",
    ]);

    // The attributes a `<script>` loads its code from, in HTML and in SVG.
    private static readonly SCRIPT_ADDRESS_ATTRIBUTES: ReadonlySet<string> = new Set<string>([
        "src",
        "href",
        "xlink:href",
    ]);

    private readonly origin: string;
    private readonly strings: readonly string[];
    private readonly operations: TemplateOperation[] = [];
    private state: TemplateScannerState = TemplateScannerState.Text;

    // Where the walk is in the template's text: which of its strings, the
    // character being read in it, the end of what has been read and kept,
    // and where the run of text not yet made into a step begins.
    private stringIndex: number = 0;
    private cursor: number = 0;
    private keptEnd: number = 0;
    private runStart: number = 0;

    private tagName: string = "";
    private nonceOperationIndex: number | null = null;
    // The first attribute of each name in the tag being read.
    private tagAttributes: Map<string, TagAttributeRecord> = new Map();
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
    // The template text just before the attribute's first `${…}`.
    private attributeSlotNearbyText: string = "";

    // Non-null while the walk is inside a quoted URL attribute's value:
    // the value's parts so far, and where the text since its last part
    // begins.
    private urlValueParts: UrlValuePart[] | null = null;
    private urlRunStart: number = 0;
    private urlValueNearbyText: string = "";

    private constructor(origin: string, strings: readonly string[])
    {
        this.origin = origin;
        this.strings = strings;
    }

    /**
     * Compile one template's text. `origin` names where the template is,
     * for messages: `CartView.render`, or `a template` when no view is
     * being rendered.
     */
    public static compile(strings: TemplateStringsArray, origin: string): CompiledTemplate
    {
        return new TemplateCompiler(origin, strings).compileStrings();
    }

    private compileStrings(): CompiledTemplate
    {
        const lastIndex = this.strings.length - 1;

        for (let stringIndex = 0; stringIndex <= lastIndex; stringIndex += 1)
        {
            const text = this.strings[stringIndex];

            // Each string is a run of its own: the `${…}` before it ended
            // the last one.
            this.stringIndex = stringIndex;
            this.cursor = 0;
            this.keptEnd = 0;
            this.runStart = 0;
            this.urlRunStart = 0;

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
        for (this.cursor = 0; this.cursor < text.length; this.cursor += 1)
        {
            const index = this.cursor;
            const character = text[index] as string;

            if (this.state === TemplateScannerState.RawText || this.state === TemplateScannerState.EscapableText)
            {
                if (this.endsRawOrEscapableText(text, index) === false)
                {
                    if (character === "<" && this.state === TemplateScannerState.EscapableText)
                    {
                        this.textElementHoldsLessThan = true;
                    }

                    this.keep();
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
            case TemplateScannerState.MarkupDeclarationDash:
            case TemplateScannerState.CommentStart:
            case TemplateScannerState.CommentStartDash:
            case TemplateScannerState.Comment:
            case TemplateScannerState.CommentEndDash:
            case TemplateScannerState.CommentEnd:
            case TemplateScannerState.CommentEndBang:
            case TemplateScannerState.BogusComment:
                this.readInCommentOrDeclaration(character);
                break;

            case TemplateScannerState.RawText:
            case TemplateScannerState.EscapableText:
                // readText() keeps these characters itself and never sends
                // one here.
                this.keep();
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

        this.keep();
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

        this.keep();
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

        this.keep();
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

        this.keep();
    }

    private readInEndTag(character: string): void
    {
        if (character === ">")
        {
            this.state = TemplateScannerState.Text;
        }

        this.keep();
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

        this.keep();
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

        this.keep();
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

        this.keep();
    }

    private readBeforeAttributeValue(character: string): void
    {
        if (TemplateCompiler.WHITESPACE.has(character))
        {
            this.keep();
        }
        else if (character === "\"" || character === "'")
        {
            this.keep();
            this.beginQuotedAttributeValue(character);
        }
        else if (character === ">")
        {
            this.endAttribute();
            this.endStartTag();
            this.keep();
        }
        else
        {
            this.state = TemplateScannerState.AttributeValueUnquoted;
            this.attributeValueText += character;
            this.keep();
        }
    }

    private readInQuotedAttributeValue(character: string, quote: string): void
    {
        if (character === quote)
        {
            this.endQuotedAttributeValue();
            this.endAttribute();
            this.state = TemplateScannerState.BeforeAttributeName;
            this.keep();
            return;
        }

        this.attributeValueText += character;
        this.keep();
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

        this.keep();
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

        this.keep();
    }

    /**
     * The comment states follow the HTML standard's, so a comment ends
     * where the browser ends it: at `-->`, and also at once for an empty
     * comment written `<!-->` or `<!--->`, and at `--!>`. A comment the
     * walk read as still open where the browser had closed it would hide
     * the markup after it, and a value placed there could land somewhere
     * the walk never saw, inside a script among others.
     */
    private readInCommentOrDeclaration(character: string): void
    {
        if (this.state === TemplateScannerState.MarkupDeclarationOpen)
        {
            // After "<!": a "-" may begin a comment, and anything else,
            // such as a doctype, runs to the next ">".
            this.state = character === "-"
                ? TemplateScannerState.MarkupDeclarationDash
                : this.declarationStateAfter(character);
        }
        else if (this.state === TemplateScannerState.MarkupDeclarationDash)
        {
            // After "<!-": a second "-" begins a comment.
            this.state = character === "-"
                ? TemplateScannerState.CommentStart
                : this.declarationStateAfter(character);
        }
        else if (this.state === TemplateScannerState.CommentStart)
        {
            this.state = this.commentStateAfterStart(character, TemplateScannerState.CommentStartDash);
        }
        else if (this.state === TemplateScannerState.CommentStartDash)
        {
            this.state = this.commentStateAfterStart(character, TemplateScannerState.CommentEnd);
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
            else if (character === "!")
            {
                this.state = TemplateScannerState.CommentEndBang;
            }
            else if (character !== "-")
            {
                this.state = TemplateScannerState.Comment;
            }
        }
        else if (this.state === TemplateScannerState.CommentEndBang)
        {
            // After "--!": a ">" ends the comment, as "-->" does.
            if (character === ">")
            {
                this.state = TemplateScannerState.Text;
            }
            else
            {
                this.state = character === "-" ? TemplateScannerState.CommentEndDash : TemplateScannerState.Comment;
            }
        }
        else if (character === ">")
        {
            this.state = TemplateScannerState.Text;
        }

        this.keep();
    }

    /**
     * Where a comment that has only just begun goes next: a ">" ends it
     * at once, as an empty comment, a "-" moves it on to `dashState`, and
     * anything else is the comment's text.
     */
    private commentStateAfterStart(character: string, dashState: TemplateScannerState): TemplateScannerState
    {
        if (character === ">")
        {
            return TemplateScannerState.Text;
        }

        return character === "-" ? dashState : TemplateScannerState.Comment;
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
        this.tagAttributes = new Map();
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
        this.refuseValuesTheWholeTagForbids();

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

    /**
     * The refusals that need the whole tag: whether a value in one
     * attribute is safe depends on another attribute, which may be
     * written after it.
     */
    private refuseValuesTheWholeTagForbids(): void
    {
        if (this.tagName === "link")
        {
            const address = this.tagAttributes.get("href");

            // A relation that is itself a value could turn out to be a
            // stylesheet, so it is treated as one.
            if (address?.holdsValue === true && (this.linkRelationIsValue() || this.linkLoadsStylesheetOrModule()))
            {
                throw this.refusalNear(TemplatePositionReason.LinkAddress, address.nearbyText);
            }
        }
        else if (this.tagName === "meta" && this.tagAttributes.has("http-equiv"))
        {
            const content = this.tagAttributes.get("content");

            if (content?.holdsValue === true)
            {
                throw this.refusalNear(TemplatePositionReason.MetaDirective, content.nearbyText);
            }
        }
    }

    private tagNeedsNonce(): boolean
    {
        if (this.tagAttributes.has("nonce"))
        {
            return false;
        }

        if (this.tagName !== "link")
        {
            return true;
        }

        // A link whose relation is a value cannot be judged here, and one
        // that loads neither a stylesheet nor a module needs no nonce.
        return this.linkRelationIsValue() === false && this.linkLoadsStylesheetOrModule();
    }

    private linkRelationIsValue(): boolean
    {
        return this.tagAttributes.get("rel")?.holdsValue === true;
    }

    private linkLoadsStylesheetOrModule(): boolean
    {
        const relation = this.tagAttributes.get("rel");

        if (relation === undefined)
        {
            return false;
        }

        return relation.valueText
            .toLowerCase()
            .split(/\s+/)
            .some((relationName) => TemplateCompiler.NONCE_BEARING_LINK_RELATIONS.has(relationName));
    }

    private beginAttribute(firstCharacter: string): void
    {
        this.state = TemplateScannerState.AttributeName;
        this.attributeName = firstCharacter.toLowerCase();
        this.attributeValueText = "";
        this.attributeValueHasSlot = false;
        this.attributeSlotNearbyText = "";
    }

    private endAttribute(): void
    {
        // Only a tag's first attribute of a name is noted: a browser keeps
        // the first of an attribute written twice and ignores the rest.
        if (this.tagAttributes.has(this.attributeName) === false)
        {
            this.tagAttributes.set(this.attributeName, {
                valueText: this.attributeValueText,
                holdsValue: this.attributeValueHasSlot,
                nearbyText: this.attributeSlotNearbyText,
            });
        }

        this.attributeName = "";
        this.attributeValueText = "";
        this.attributeValueHasSlot = false;
        this.attributeSlotNearbyText = "";
    }

    private beginQuotedAttributeValue(quote: string): void
    {
        this.state = quote === "\""
            ? TemplateScannerState.AttributeValueDoubleQuoted
            : TemplateScannerState.AttributeValueSingleQuoted;

        if (UrlSchemeGuard.isUrlAttribute(this.attributeName))
        {
            // The opening quote has been kept, so the static run ends with
            // it and the URL's own text begins after it.
            this.flushStaticText();
            this.urlValueParts = [];
            this.urlRunStart = this.keptEnd;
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
            // The URL holds no value, so it is the template's own text and
            // stays in the static run.
            this.runStart = this.urlRunStart;
        }
        else
        {
            this.pushUrlTextSinceLastPart(this.urlValueParts);
            this.operations.push({
                kind: "url-value",
                attributeName: this.attributeName,
                parts: this.urlValueParts,
                nearbyText: this.urlValueNearbyText,
            });

            // The URL's text went into that step, so the static run
            // begins again after it.
            this.runStart = this.keptEnd;
        }

        this.urlValueParts = null;
    }

    private pushUrlTextSinceLastPart(urlValueParts: UrlValuePart[]): void
    {
        const text = this.currentString().slice(this.urlRunStart, this.keptEnd);

        if (text !== "")
        {
            urlValueParts.push({ kind: "static", text: text });
        }

        this.urlRunStart = this.keptEnd;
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
            case TemplateScannerState.MarkupDeclarationDash:
            case TemplateScannerState.CommentStart:
            case TemplateScannerState.CommentStartDash:
            case TemplateScannerState.Comment:
            case TemplateScannerState.CommentEndDash:
            case TemplateScannerState.CommentEnd:
            case TemplateScannerState.CommentEndBang:
            case TemplateScannerState.BogusComment:
                throw this.refusal(TemplatePositionReason.InsideComment);

            default:
                throw this.unhandledState(this.state);
        }
    }

    private placeSlotInQuotedAttributeValue(slotIndex: number): void
    {
        const refusalReason = this.reasonAttributeTakesNoValue();

        if (refusalReason !== null)
        {
            throw this.refusal(refusalReason);
        }

        if (this.attributeValueHasSlot === false)
        {
            this.attributeValueHasSlot = true;
            this.attributeSlotNearbyText = this.nearbyText();
        }

        if (this.urlValueParts === null)
        {
            this.placeSlotOperation(slotIndex, SlotPosition.AttributeValue);
            return;
        }

        if (this.urlValueParts.length === 0)
        {
            this.urlValueNearbyText = this.nearbyText();
        }

        this.pushUrlTextSinceLastPart(this.urlValueParts);
        this.urlValueParts.push({ kind: "slot", slotIndex: slotIndex });
    }

    /**
     * Why the attribute being read takes no value at all, or `null` when
     * it may take one. These are the refusals that the attribute's name
     * and its tag's name settle between them; the ones that depend on a
     * second attribute are made when the tag ends.
     */
    private reasonAttributeTakesNoValue(): TemplatePositionReason | null
    {
        const unsafeNameReason = UnsafeAttributeNames.reasonFor(this.attributeName);

        if (unsafeNameReason !== null)
        {
            return unsafeNameReason;
        }
        else if (TemplateCompiler.ANIMATION_TAGS.has(this.tagName))
        {
            return TemplatePositionReason.AnimationAttribute;
        }
        else if (this.tagName === "script" && TemplateCompiler.SCRIPT_ADDRESS_ATTRIBUTES.has(this.attributeName))
        {
            return TemplatePositionReason.ScriptAddress;
        }
        else if (this.tagName === "base" && this.attributeName === "href")
        {
            return TemplatePositionReason.BaseAddress;
        }
        else if (this.tagName === "meta" && this.attributeName === "http-equiv")
        {
            return TemplatePositionReason.MetaDirective;
        }

        return null;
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
        if (TemplateCompiler.TAGS_WITHOUT_ATTRIBUTE_SETS.has(this.tagName) || TemplateCompiler.ANIMATION_TAGS.has(this.tagName))
        {
            throw this.refusal(TemplatePositionReason.AttributeSetOnRestrictedTag);
        }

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
            nearbyText: this.nearbyText(),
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

    /** Take the character being read into the text read so far. */
    private keep(): void
    {
        this.keptEnd = this.cursor + 1;
    }

    /**
     * Make a step of the template's own text read since the last step:
     * one slice of the current string, from where the run began to the
     * last character kept.
     */
    private flushStaticText(): void
    {
        if (this.keptEnd > this.runStart)
        {
            this.operations.push({ kind: "static", text: this.currentString().slice(this.runStart, this.keptEnd) });
        }

        this.runStart = this.keptEnd;
    }

    private currentString(): string
    {
        return this.strings[this.stringIndex] ?? "";
    }

    /**
     * The template text just before the place the walk has reached, for a
     * message: the end of what has been read, with each earlier `${…}`
     * shown as a marker. Worked out only when a step or an error needs
     * it.
     */
    private nearbyText(): string
    {
        let text = this.currentString().slice(0, this.keptEnd);

        for (
            let earlierIndex = this.stringIndex - 1;
            earlierIndex >= 0 && text.length < TemplateCompiler.NEARBY_TEXT_LENGTH;
            earlierIndex -= 1
        )
        {
            text = (this.strings[earlierIndex] ?? "") + TemplateCompiler.SLOT_MARKER + text;
        }

        return text.slice(-TemplateCompiler.NEARBY_TEXT_LENGTH);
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
        return this.refusalNear(reason, this.nearbyText());
    }

    private refusalNear(reason: TemplatePositionReason, nearbyText: string): TemplatePositionError
    {
        return new TemplatePositionError(reason, this.origin, nearbyText);
    }
}
