import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";
import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown when a template is compiled, which happens the first time it
 * renders, and a `${…}` sits where a value cannot be written safely: in
 * an unquoted attribute, inside a `<script>` or `<style>` block, inside a
 * comment, in a tag or attribute name, in an attribute a value could
 * turn into code, in the address a tag loads code from, or after a `<`
 * written inside a `<title>` or a `<textarea>`. Also thrown for a template whose own text stops in the
 * middle of a tag, an attribute, a comment or one of those elements.
 *
 * The message names the view and the template text just before the place,
 * and says what to write instead.
 */
export class TemplatePositionError extends ViewError
{
    public static override readonly displayName: string = "TemplatePositionError";

    public override readonly code = "view-template-position" as const;

    public readonly reason: TemplatePositionReason;

    public readonly origin: string;

    public readonly nearbyText: string;

    public constructor(reason: TemplatePositionReason, origin: string, nearbyText: string, options?: { cause?: unknown })
    {
        super(TemplatePositionError.describe(reason, origin, nearbyText), options);
        this.name = "TemplatePositionError";
        this.reason = reason;
        this.origin = origin;
        this.nearbyText = nearbyText;
    }

    private static describe(reason: TemplatePositionReason, origin: string, nearbyText: string): string
    {
        const place = `in ${origin} near ${JSON.stringify(nearbyText)}`;
        const slot = "${…}";

        if (reason === TemplatePositionReason.UnquotedAttribute)
        {
            return `Unquoted attribute ${place}. Put the value in quotes: name="${slot}".`;
        }
        else if (reason === TemplatePositionReason.InsideScript)
        {
            return `A value cannot be written inside a <script> block ${place}. ` +
                "Hand data to a script with this.jsonDataBlock(), and read it from the script.";
        }
        else if (reason === TemplatePositionReason.InsideStyle)
        {
            return `A value cannot be written inside a <style> block ${place}. ` +
                "Set a class or a custom property on an element instead.";
        }
        else if (reason === TemplatePositionReason.InsideComment)
        {
            return `A value cannot be written inside a comment or a declaration ${place}. Remove the ${slot} from it.`;
        }
        else if (reason === TemplatePositionReason.TagName)
        {
            return `A value cannot be a tag's name ${place}. Write the tag out, and choose between templates in the view.`;
        }
        else if (reason === TemplatePositionReason.AttributeName)
        {
            return `A value cannot be part of an attribute's name ${place}. Write the attribute's name out.`;
        }
        else if (reason === TemplatePositionReason.EventHandlerAttribute)
        {
            return `A value cannot be written into an event-handler attribute ${place}: the browser runs it as script. ` +
                "Attach the handler from a script instead.";
        }
        else if (reason === TemplatePositionReason.StyleAttribute)
        {
            return `A value cannot be written into a style attribute ${place}. Set a class on the element instead.`;
        }
        else if (reason === TemplatePositionReason.SrcsetAttribute)
        {
            return `A value cannot be written into a srcset or imagesrcset attribute ${place}: ` +
                "it holds several URLs, which cannot be checked as one.";
        }
        else if (reason === TemplatePositionReason.SrcdocAttribute)
        {
            return `A value cannot be written into a srcdoc attribute ${place}: the browser reads the attribute's ` +
                "value as a page of HTML, so escaping the value does not make it safe. Serve the frame's page from " +
                "a route, and set the frame's src.";
        }
        else if (reason === TemplatePositionReason.AnimationAttribute)
        {
            return `A value cannot be written into an attribute of an SVG animation element ${place}: ` +
                "the element can set another element's link, which cannot be checked here. Write the animation's values out.";
        }
        else if (reason === TemplatePositionReason.ScriptAddress)
        {
            return `A value cannot be the address a <script> loads ${place}: the browser runs whatever that address ` +
                "returns, and an allowed scheme does not make a visitor's address safe. Write the address out.";
        }
        else if (reason === TemplatePositionReason.LinkAddress)
        {
            return `A value cannot be the address of a <link> that loads a stylesheet or a module, or whose rel is ` +
                `itself a value, ${place}: the browser loads and applies whatever that address returns. Write the ` +
                "address out, or write the rel out when the link loads neither.";
        }
        else if (reason === TemplatePositionReason.BaseAddress)
        {
            return `A value cannot be written into the href of a <base> ${place}: it moves every relative address ` +
                "on the page, the scripts' included. Write the address out.";
        }
        else if (reason === TemplatePositionReason.MetaDirective)
        {
            return `A value cannot be written into a <meta> that carries http-equiv ${place}: its content is an ` +
                "instruction to the browser, such as a redirect, not text. Write the instruction out, or send it as a " +
                "response header.";
        }
        else if (reason === TemplatePositionReason.AttributeSetOnRestrictedTag)
        {
            return `A set of attributes cannot be written into a <script>, <style>, <link>, <base> or <meta> tag, or ` +
                `an SVG animation element, ${place}: its attributes decide what the browser loads and runs. Write ` +
                "the attributes out.";
        }
        else if (reason === TemplatePositionReason.AfterLessThanInTextElement)
        {
            return `A value cannot follow a "<" written inside a <title> or a <textarea> ${place}: ` +
                "the browser may read what follows the \"<\" as a tag. Write the \"<\" as &lt;.";
        }
        else if (reason === TemplatePositionReason.TagSlotNotSeparated)
        {
            return `A ${slot} between a tag's attributes must be followed by a space or the end of the tag ${place}.`;
        }
        else if (reason === TemplatePositionReason.InvalidEscapeSequence)
        {
            return `Template text holds an escape sequence JavaScript cannot read, such as a lone \\u or \\x, ${place}.`;
        }

        return `Template text ends inside a tag, an attribute, a comment, or a <script>, <style>, <title> or <textarea> ` +
            `element ${place}. ` +
            "Each template must be a whole piece of HTML.";
    }
}
