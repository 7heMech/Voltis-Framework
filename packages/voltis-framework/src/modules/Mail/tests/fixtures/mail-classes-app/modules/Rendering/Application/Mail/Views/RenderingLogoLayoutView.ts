import { MailView } from "@voltis/modules/Mail/MailView";
import { html } from "@voltis/modules/View/Helpers/html";
import type { Template } from "@voltis/modules/View/Template";

export type RenderingLogoLayoutViewProps = {
    readonly logoPath: string;
    readonly content: Template | MailView<object>;
};

/** A mail layout that embeds a logo above whatever content it is given. */
export class RenderingLogoLayoutView extends MailView<RenderingLogoLayoutViewProps>
{
    public override render(): Template
    {
        return html`
            <html>
                <body>
                    <img id="layout-logo" src="${ this.embed(this.props.logoPath) }" alt="Logo">
                    ${ this.props.content }
                </body>
            </html>
        `;
    }
}
