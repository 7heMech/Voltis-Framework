import { SlotPosition } from "@voltis/modules/View/Enums/SlotPosition";
import { TagContent } from "@voltis/modules/View/Enums/TagContent";
import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { TemplateScannerState } from "@voltis/modules/View/Enums/TemplateScannerState";
import { TemplatePositionError } from "@voltis/modules/View/Errors/TemplatePositionError";
import { UnhandledTemplateStateError } from "@voltis/modules/View/Errors/UnhandledTemplateStateError";
import { UnsafeAttributeNames } from "@voltis/modules/View/Escaping/UnsafeAttributeNames";
import { UrlSchemeGuard } from "@voltis/modules/View/Escaping/UrlSchemeGuard";
import { MarkupContexts } from "@voltis/modules/View/Rendering/MarkupContexts";
import { OpenElementTracker } from "@voltis/modules/View/Rendering/OpenElementTracker";
import type { CompiledTemplate, TemplateOperation, UrlValuePart } from "@voltis/modules/View/Types/CompiledTemplate";
import type { MarkupContext } from "@voltis/modules/View/Types/MarkupContext";
import type { TagAttributeRecord } from "@voltis/modules/View/Types/TagAttributeRecord";

/**
 * Turns the text of one template into the steps that render it.
 *
 * It walks the text a template wrote, character by character, keeping
 * track of where in the HTML it is: between tags, in a tag's name, in an
 * attribute's name or value, in a comment, in a `<script>`, a `<style>`
 * or another element whose content is raw text. Each `${…}` is met in
 * one of those places, and the place decides what happens to it:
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
 *   style block, raw text, a comment, a CDATA section, an end tag, a
 *   name, or an attribute the browser runs or reads as HTML. The same
 *   goes for the address a `<script>`, a stylesheet or module `<link>`
 *   or a `<base>` loads from, and for a `<meta>` that instructs the
 *   browser: an allowed scheme does not make a visitor's address safe
 *   to load code from.
 *
 * Inside `<svg>` and `<math>` the browser reads tags by other rules, which
 * `OpenElementTracker` follows for the walk. A template is compiled for
 * the place it is written in, so one placed between the tags of another
 * inside SVG or MathML is read as the browser reads it there.
 *
 * A `<noscript>` is read two ways at once. A browser with scripting off
 * reads its content as markup, as the walk does, and one with scripting
 * on reads it as raw text up to the first `</noscript`. A value placed
 * inside one is written with its "<" escaped, and HTML from `sanitise()`
 * never holds a `<noscript>`, so neither can end the element early;
 * HTML from `raw()` is the application's own, as it is everywhere. A
 * `</noscript` the template writes anywhere but as an end tag between
 * tags is refused, since there the two readings part.
 *
 * It also marks where a `nonce` attribute belongs: just after the name
 * of every `<script>` and `<style>` tag, and of a `<link>` that loads a
 * stylesheet or preloads a module, unless the tag already carries one.
 *
 * It is not an HTML parser: it builds no tree, and outside SVG and
 * MathML it does not check that tags match. It follows enough of the
 * tokeniser's rules to know what each `${…}` would be written into. Where it cannot follow the browser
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

    // Tags a content security policy governs, which get a nonce unless
    // they carry one. A <link> gets one too when it loads a stylesheet or
    // a module.
    private static readonly NONCE_TAGS: ReadonlySet<string> = new Set<string>(["script", "style"]);

    private static readonly CDATA_OPENING: string = "[CDATA[";
    private static readonly CDATA_CLOSING: string = "]]>";
    private static readonly NOSCRIPT_END_TAG_OPENING: string = "</noscript";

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
    private readonly context: MarkupContext;
    private readonly openElements: OpenElementTracker;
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
    // Whether the tag being read is an end tag, whose attributes a
    // browser reads and then drops, and the name written in it.
    private tagIsEndTag: boolean = false;
    private nameInEndTag: string = "";
    private startTagIsSelfClosing: boolean = false;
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
    // Whether a browser with scripting on would be reading the text here
    // as the raw content of a <noscript>, which it does from the
    // <noscript> tag to the next "</noscript". The walk itself reads that
    // content as markup, as a browser with scripting off does.
    private scriptingReadsNoscriptContent: boolean;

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

    private constructor(origin: string, strings: readonly string[], context: MarkupContext)
    {
        this.origin = origin;
        this.strings = strings;
        this.context = context;
        this.openElements = new OpenElementTracker(context);
        this.scriptingReadsNoscriptContent = context.insideNoscript;
    }

    /**
     * Compile one template's text for the place it is written in, which
     * is a page's own level unless `context` says otherwise. `origin`
     * names where the template is, for messages: `CartView.render`, or
     * `a template` when no view is being rendered.
     */
    public static compile(
        strings: TemplateStringsArray,
        origin: string,
        context: MarkupContext = MarkupContexts.PAGE
    ): CompiledTemplate
    {
        return new TemplateCompiler(origin, strings, context).compileStrings();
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

            if (this.scriptingReadsNoscriptContent && character === "<" && TemplateCompiler.startsNoscriptEndTag(text, index))
            {
                this.endNoscriptRawText();
            }

            if (this.state === TemplateScannerState.CdataSection)
            {
                this.readInCdataSection(text, index);
                continue;
            }

            if (this.opensCdataSection(text, index))
            {
                // The "[CDATA[" is kept whole, and the walk goes on after it.
                this.cursor = index + TemplateCompiler.CDATA_OPENING.length - 1;
                this.keep();
                this.state = TemplateScannerState.CdataSection;
                continue;
            }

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
            case TemplateScannerState.CdataSection:
                // readText() keeps these characters itself and never sends
                // one here.
                this.keep();
                break;

            default:
                throw this.unhandledState(this.state);
        }
    }

    /**
     * End the raw text of a `<noscript>`, at the `</noscript` the walk
     * has just reached.
     *
     * A page may be loaded with scripting on or off, and a browser reads
     * a `<noscript>` differently in each case:
     *
     * - with scripting off, its content is markup, which is how the walk
     *   reads it;
     * - with scripting on, its content is raw text that ends at the first
     *   `</noscript`, which `scriptingReadsNoscriptContent` keeps track of.
     *
     * With scripting on, this `</noscript` always ends the element. With
     * scripting off, it is an end tag too only when the walk is between
     * tags, or just after a "<" that turned out to be text. Anywhere else,
     * such as inside an attribute's value, a comment or a `<style>`, it
     * is part of that with scripting off, yet with scripting on it ends
     * the `<noscript>` and what follows is read as markup, where a later
     * value could be read as script. The template is refused there, so it
     * is read the same way whether scripting is on or off.
     */
    private endNoscriptRawText(): void
    {
        const scriptingOffReadsAnEndTagToo = this.state === TemplateScannerState.Text
            || this.state === TemplateScannerState.TagOpen;

        if (scriptingOffReadsAnEndTagToo === false)
        {
            throw this.refusal(TemplatePositionReason.NoscriptEndInMarkup);
        }

        this.scriptingReadsNoscriptContent = false;
    }

    /** Whether a `<![CDATA[` begins a CDATA section here, which happens only inside SVG and MathML. */
    private opensCdataSection(text: string, index: number): boolean
    {
        return this.state === TemplateScannerState.MarkupDeclarationOpen
            && text.startsWith(TemplateCompiler.CDATA_OPENING, index)
            && this.openElements.allowsCdata();
    }

    private readInCdataSection(text: string, index: number): void
    {
        if (text.startsWith(TemplateCompiler.CDATA_CLOSING, index))
        {
            this.cursor = index + TemplateCompiler.CDATA_CLOSING.length - 1;
            this.state = TemplateScannerState.Text;
        }

        this.keep();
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
            this.beginReadingStartTag(character);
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
            this.reserveNoncePlace();
            this.state = TemplateScannerState.BeforeAttributeName;
        }
        else if (character === "/")
        {
            this.reserveNoncePlace();
            this.state = TemplateScannerState.SelfClosingStartTag;
        }
        else if (character === ">")
        {
            this.reserveNoncePlace();
            this.finishReadingTag();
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
            this.beginReadingEndTag(character);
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

    /**
     * An end tag's name, read as a start tag's is. A browser reads the
     * attributes an end tag is written with, quotes and all, and then
     * drops them, so what follows the name is read by the attribute
     * states and the tag ends at the first ">" outside a quoted value.
     */
    private readInEndTag(character: string): void
    {
        if (TemplateCompiler.WHITESPACE.has(character))
        {
            this.state = TemplateScannerState.BeforeAttributeName;
        }
        else if (character === "/")
        {
            this.state = TemplateScannerState.SelfClosingStartTag;
        }
        else if (character === ">")
        {
            this.finishReadingTag();
        }
        else
        {
            this.nameInEndTag += character.toLowerCase();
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
            this.finishReadingTag();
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
            this.finishReadingTag();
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
            this.finishReadingTag();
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
            this.finishReadingTag();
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
            this.finishReadingTag();
        }
        else
        {
            this.attributeValueText += character;
        }

        this.keep();
    }

    /**
     * After a "/" in a tag: a ">" ends the tag, and any other character
     * is read again as it would be between attributes, as a browser
     * reads it. So a second "/" is another "/", and `<a //onclick="…">`
     * has an `onclick` attribute, not one named "/onclick".
     */
    private readInSelfClosingStartTag(character: string): void
    {
        if (character === ">")
        {
            this.startTagIsSelfClosing = true;
            this.finishReadingTag();
            this.keep();
            return;
        }

        this.readBeforeAttributeName(character);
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

    /** A start tag's first letter has been read: begin reading its name and attributes. */
    private beginReadingStartTag(firstCharacter: string): void
    {
        this.state = TemplateScannerState.TagName;
        this.tagName = firstCharacter.toLowerCase();
        this.tagIsEndTag = false;
        this.startTagIsSelfClosing = false;
        this.nonceOperationIndex = null;
        this.tagAttributes = new Map();
    }

    /** An end tag's first letter has been read: begin reading the name it closes. */
    private beginReadingEndTag(firstCharacter: string): void
    {
        this.state = TemplateScannerState.EndTagName;
        this.tagName = "";
        this.nameInEndTag = firstCharacter.toLowerCase();
        this.tagIsEndTag = true;
        this.startTagIsSelfClosing = false;
        this.nonceOperationIndex = null;
        this.tagAttributes = new Map();
    }

    /** The ">" that closes the tag being read, a start tag or an end tag, has been reached. */
    private finishReadingTag(): void
    {
        if (this.tagIsEndTag)
        {
            this.finishReadingEndTag();
        }
        else
        {
            this.finishReadingStartTag();
        }
    }

    /**
     * A start tag's name is complete and the character after it has not
     * been kept yet, so this is the place a `nonce` attribute would go. A
     * tag that may need one gets an empty step here, which
     * `finishReadingStartTag()` turns into the nonce step once the whole
     * tag has been read.
     */
    private reserveNoncePlace(): void
    {
        if (TemplateCompiler.NONCE_TAGS.has(this.tagName) || this.tagName === "link")
        {
            this.flushStaticText();
            this.nonceOperationIndex = this.operations.length;
            this.operations.push({ kind: "static", text: "" });
        }
    }

    /**
     * Act on a start tag the walk has read whole: refuse what its
     * attributes forbid together, place its nonce, and set how the text
     * after it is read.
     */
    private finishReadingStartTag(): void
    {
        this.refuseValuesTheWholeTagForbids();

        if (this.nonceOperationIndex !== null && this.tagNeedsNonce())
        {
            this.operations[this.nonceOperationIndex] = { kind: "nonce" };
        }

        this.nonceOperationIndex = null;

        const startTagOutcome = this.openElements.startTag(this.tagName, this.tagAttributes, this.startTagIsSelfClosing);

        if (startTagOutcome.outcome === "refused")
        {
            throw this.refusal(startTagOutcome.reason);
        }

        if (startTagOutcome.opensNoscript)
        {
            this.scriptingReadsNoscriptContent = true;
        }

        if (startTagOutcome.content === TagContent.RawText)
        {
            this.state = TemplateScannerState.RawText;
            this.closingTagName = this.tagName;
            this.scriptTextIsEscaped = false;
            this.scriptTextIsDoubleEscaped = false;
        }
        else if (startTagOutcome.content === TagContent.EscapableText)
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

    /** Act on an end tag the walk has read whole: close what it closes, or refuse it. */
    private finishReadingEndTag(): void
    {
        const endTagOutcome = this.openElements.endTag(this.nameInEndTag);

        if (endTagOutcome.outcome === "refused")
        {
            throw this.refusal(endTagOutcome.reason);
        }

        this.state = TemplateScannerState.Text;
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
        if (this.tagIsEndTag && TemplateCompiler.isInsideTagAfterName(this.state))
        {
            throw this.refusal(TemplatePositionReason.InsideEndTag);
        }

        switch (this.state)
        {
            case TemplateScannerState.Text:
                this.placeSlotBetweenTags(slotIndex);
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
                throw this.refusal(this.reasonForValueInRawText());

            case TemplateScannerState.CdataSection:
                throw this.refusal(TemplatePositionReason.InsideCdata);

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

    /** Whether the walk is inside a tag, past its name, where an end tag's attributes are read. */
    private static isInsideTagAfterName(state: TemplateScannerState): boolean
    {
        return state === TemplateScannerState.BeforeAttributeName
            || state === TemplateScannerState.AttributeName
            || state === TemplateScannerState.AfterAttributeName
            || state === TemplateScannerState.BeforeAttributeValue
            || state === TemplateScannerState.AttributeValueDoubleQuoted
            || state === TemplateScannerState.AttributeValueSingleQuoted
            || state === TemplateScannerState.AttributeValueUnquoted
            || state === TemplateScannerState.SelfClosingStartTag;
    }

    private reasonForValueInRawText(): TemplatePositionReason
    {
        if (this.closingTagName === "script")
        {
            return TemplatePositionReason.InsideScript;
        }

        if (this.closingTagName === "style")
        {
            return TemplatePositionReason.InsideStyle;
        }

        return TemplatePositionReason.InsideRawTextElement;
    }

    /**
     * A value between tags is written escaped, or rendered in place when
     * it is a template, a view or trusted HTML. Inside an SVG or MathML
     * `<script>` or `<style>`, whose content a browser reads as markup and
     * then runs or applies, it is refused as it is in an HTML one.
     */
    private placeSlotBetweenTags(slotIndex: number): void
    {
        const scriptOrStyle = this.openElements.foreignScriptOrStyleAround();

        if (scriptOrStyle === "script")
        {
            throw this.refusal(TemplatePositionReason.InsideScript);
        }

        if (scriptOrStyle === "style")
        {
            throw this.refusal(TemplatePositionReason.InsideStyle);
        }

        this.placeSlotOperation(slotIndex, SlotPosition.Text);
    }

    private placeSlotInQuotedAttributeValue(slotIndex: number): void
    {
        const refusalReason = this.reasonAttributeTakesNoValue();

        // A style attribute takes one kind of value, the declarations
        // styles() checked, so its slot is placed here and judged by the
        // renderer, which sees the value.
        const isStyleAttributeSlot = refusalReason === TemplatePositionReason.StyleAttribute;

        if (refusalReason !== null && isStyleAttributeSlot === false)
        {
            throw this.refusal(refusalReason);
        }

        if (this.attributeValueHasSlot === false)
        {
            this.attributeValueHasSlot = true;
            this.attributeSlotNearbyText = this.nearbyText();
        }

        if (isStyleAttributeSlot)
        {
            this.placeSlotOperation(slotIndex, SlotPosition.StyleAttributeValue);
            return;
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
        else if (this.tagName === "annotation-xml" && this.attributeName === "encoding")
        {
            // Inside MathML the encoding decides whether the element's
            // content is read as HTML.
            return TemplatePositionReason.AttributeDecidesHowContentIsRead;
        }

        return null;
    }

    /**
     * A value inside a `<title>` or a `<textarea>` is text. One that
     * follows a "<" written in the element is refused: the value could
     * finish an end tag the template began, closing the element where
     * the walk still takes itself to be inside it.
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

        if (this.openElements.attributeSetDecidesReading(this.tagName))
        {
            throw this.refusal(TemplatePositionReason.AttributeDecidesHowContentIsRead);
        }

        this.dropSpaceBeforeTagSlot();
        this.placeSlotOperation(slotIndex, SlotPosition.TagAttributes);
        this.tagSlotAwaitsSeparator = true;
    }

    /**
     * Each attribute a set writes carries the space before it, so the
     * space the template writes before the set is left out of what is
     * written: `<a ${ attributes }>` is written `<a>` when the set holds
     * nothing, and `<a href="…">` when it holds one attribute, never
     * `<a >` or `<a  href="…">`. Only HTML's whitespace is left out, and
     * only the run just before the set.
     */
    private dropSpaceBeforeTagSlot(): void
    {
        this.flushStaticText();

        const lastIndex = this.operations.length - 1;
        const lastOperation = this.operations[lastIndex];

        if (lastOperation === undefined || lastOperation.kind !== "static")
        {
            return;
        }

        let keptLength = lastOperation.text.length;

        while (keptLength > 0 && TemplateCompiler.WHITESPACE.has(lastOperation.text.charAt(keptLength - 1)))
        {
            keptLength -= 1;
        }

        this.operations[lastIndex] = { kind: "static", text: lastOperation.text.slice(0, keptLength) };
    }

    private placeSlotOperation(slotIndex: number, position: SlotPosition): void
    {
        this.flushStaticText();
        this.operations.push({
            kind: "slot",
            slotIndex: slotIndex,
            position: position,
            context: this.openElements.contextHere(this.scriptingReadsNoscriptContent),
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

        // A template that leaves an <svg>, a <math> or a <noscript> open
        // would have the text written after it read inside one. One placed
        // inside a <noscript> may close it, since both readings then agree
        // that the element has ended.
        const leavesNoscriptOpen = this.scriptingReadsNoscriptContent && this.context.insideNoscript === false;

        if (this.openElements.hasClosedEveryElementOpened() === false || leavesNoscriptOpen)
        {
            throw this.refusal(TemplatePositionReason.UnclosedElement);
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
     * Whether a `</noscript` that a browser with scripting on takes as
     * the end of a `<noscript>` begins at `index`: the name, in either
     * case, followed by whitespace, "/" or ">". The end of the text
     * counts too, since a value written next may begin with one of them.
     */
    private static startsNoscriptEndTag(text: string, index: number): boolean
    {
        const nameEnd = index + TemplateCompiler.NOSCRIPT_END_TAG_OPENING.length;

        if (text.slice(index, nameEnd).toLowerCase() !== TemplateCompiler.NOSCRIPT_END_TAG_OPENING)
        {
            return false;
        }

        const characterAfterName = text[nameEnd];

        return characterAfterName === undefined
            || TemplateCompiler.WHITESPACE.has(characterAfterName)
            || characterAfterName === "/"
            || characterAfterName === ">";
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
