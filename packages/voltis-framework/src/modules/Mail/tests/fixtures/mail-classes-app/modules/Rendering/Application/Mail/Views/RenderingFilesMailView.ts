import { MailView } from "@voltis/modules/Mail/MailView";
import { html } from "@voltis/modules/View/Helpers/html";
import { RenderingLogoLayoutView } from "./RenderingLogoLayoutView";

export type RenderingFilesMailViewProps = {
    readonly logoPath: string;
    readonly badgePath: string;
};

/**
 * An HTML body that embeds the logo its layout also embeds, and a badge
 * of its own, so one email embeds the same file from two views.
 */
export class RenderingFilesMailView extends MailView<RenderingFilesMailViewProps>
{
    public override render(): RenderingLogoLayoutView
    {
        return new RenderingLogoLayoutView({
            logoPath: this.props.logoPath,
            content: html`
                <p>
                    <img id="content-logo" src="${ this.embed(this.props.logoPath) }" alt="Logo">
                    <img id="content-badge" src="${ this.embed(this.props.badgePath) }" alt="Badge">
                </p>
            `,
        });
    }
}
