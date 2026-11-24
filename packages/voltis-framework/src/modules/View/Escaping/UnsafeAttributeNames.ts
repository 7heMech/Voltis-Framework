import { TemplatePositionReason } from "@voltis/modules/View/Enums/TemplatePositionReason";

/**
 * The attributes no value is ever written into, whoever asks: a template
 * with a `${…}` in one, or `attributes()` given one by name. Escaping
 * does not make a value safe in them, because the browser does not read
 * their value as text: it runs it, reads it as CSS or HTML, or reads it
 * as a list of addresses that cannot be checked as one.
 *
 * Both callers ask this one class, so the two lists cannot drift apart.
 */
export class UnsafeAttributeNames
{
    /**
     * Why no value may be written into the attribute of this name, or
     * `null` when one may. The name is given in lower case.
     */
    public static reasonFor(lowerCaseAttributeName: string): TemplatePositionReason | null
    {
        if (lowerCaseAttributeName.startsWith("on"))
        {
            return TemplatePositionReason.EventHandlerAttribute;
        }
        else if (lowerCaseAttributeName === "style")
        {
            return TemplatePositionReason.StyleAttribute;
        }
        else if (lowerCaseAttributeName === "srcset" || lowerCaseAttributeName === "imagesrcset")
        {
            return TemplatePositionReason.SrcsetAttribute;
        }
        else if (lowerCaseAttributeName === "srcdoc")
        {
            return TemplatePositionReason.SrcdocAttribute;
        }

        return null;
    }
}
