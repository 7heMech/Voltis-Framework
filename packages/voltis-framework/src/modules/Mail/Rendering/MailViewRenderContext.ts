import { MailEmbeds } from "#voltis/modules/Mail/Rendering/MailEmbeds";
import type { MailLinks } from "#voltis/modules/Mail/Rendering/MailLinks";
import type { ViewRenderContext } from "#voltis/modules/View/Contracts/ViewRenderContext";
import type { ViewSessionReader } from "#voltis/modules/View/Contracts/ViewSessionReader";
import type { ViewUrlBuilder } from "#voltis/modules/View/Contracts/ViewUrlBuilder";
import { RenderKind } from "#voltis/modules/View/Enums/RenderKind";

/**
 * The context of a mail view's render: the render of an email's HTML
 * body. An email has no response, so no nonce, and no request, so no
 * session. What it does have is the links a mail view builds, which are
 * always full URLs, and the files its views embed, which the mail then
 * carries. One context serves one email.
 *
 * `urlBuilder()` is what a page's link helpers read, and a page's view is
 * refused in a mail render, so nothing reads it here.
 */
export class MailViewRenderContext implements ViewRenderContext
{
    public static readonly displayName: string = "MailViewRenderContext";

    // A registry symbol, so a mail view recognises the context of a mail
    // render across copies of this module.
    private static readonly BRAND: symbol = Symbol.for("voltis.mail.mailViewRenderContext");

    public readonly kind: RenderKind = RenderKind.Mail;

    public readonly nonce: string | null = null;

    public readonly links: MailLinks;

    public readonly embeds: MailEmbeds = new MailEmbeds();

    public constructor(links: MailLinks)
    {
        this.links = links;

        Object.defineProperty(this, MailViewRenderContext.BRAND, { value: true });
    }

    public static isMailViewRenderContext(candidate: unknown): candidate is MailViewRenderContext
    {
        return typeof candidate === "object"
            && candidate !== null
            && (candidate as Record<symbol, unknown>)[MailViewRenderContext.BRAND] === true;
    }

    public sessionReader(): ViewSessionReader | null
    {
        return null;
    }

    public urlBuilder(): ViewUrlBuilder | null
    {
        return null;
    }
}
