import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { RouteParameterMap } from "@voltis/modules/Http/Routing/Types/RouteParameterMap";
import type { Backoff } from "@voltis/modules/Job/Backoff";
import { MailHelperUnavailableError } from "@voltis/modules/Mail/Errors/MailHelperUnavailableError";
import type { MailAttachment } from "@voltis/modules/Mail/MailAttachment";
import { MailProtocol } from "@voltis/modules/Mail/MailProtocol";
import type { MailLinks } from "@voltis/modules/Mail/Rendering/MailLinks";
import type { MailAddressInput } from "@voltis/modules/Mail/Types/MailAddressInput";
import type { MailHeaders } from "@voltis/modules/Mail/Types/MailHeaders";
import type { MailHtmlBody } from "@voltis/modules/Mail/Types/MailHtmlBody";
import type { MailRecipients } from "@voltis/modules/Mail/Types/MailRecipients";
import type { NoMailProps } from "@voltis/modules/Mail/Types/NoMailProps";

/**
 * The base of a mail class: one kind of email the application sends, with
 * its subject, its bodies and anything else it carries.
 *
 *   ```ts
 *   export class WelcomeMail extends MailMessage<{ readonly name: string }>
 *   {
 *       public subject(): string
 *       {
 *           return `Welcome, ${ this.props.name }`;
 *       }
 *
 *       public html(): WelcomeMailView
 *       {
 *           return new WelcomeMailView({ name: this.props.name });
 *       }
 *   }
 *
 *   await Mail.to(user.email).send(WelcomeMail, { name: user.name });
 *   ```
 *
 * The container builds a fresh instance for each mail, so a mail class
 * takes its dependencies through its constructor, as a job does. Its data
 * arrives separately, as `this.props`, once it is built: the props are
 * not there yet inside the constructor.
 *
 * `subject()` is required, and a mail has `html()`, `text()` or both.
 * Each method may return its value or a promise of it, so one can await a
 * dependency.
 *
 * A mail queued with `queue()` is stored as its class and its props, and
 * built by the queue worker that sends it, so its props must be plain
 * data, as a job's payload is. The statics below say how it is queued
 * when the call does not: a queued mail gets one attempt unless
 * `maxAttempts` or the call asks for more.
 */
export abstract class MailMessage<PropsType extends object = NoMailProps>
{
    public static readonly displayName: string = "MailMessage";

    public static readonly [MailProtocol.MAIL_BRAND]: true = true;

    /** The queue this mail goes on when it is queued and the call names none. */
    public static readonly queue?: string;

    /** The queue connection this mail goes on when it is queued and the call names none. */
    public static readonly connection?: string;

    /**
     * How many attempts this mail gets when it is queued and the call
     * names none. One means it is never sent twice. With more, a mail
     * whose worker was lost, or whose attempt passed its timeout, just
     * after the mail server took it is sent again, so the mail can arrive
     * twice.
     */
    public static readonly maxAttempts?: number;

    /** How long this mail waits between attempts, when it has more than one. */
    public static readonly backoff?: Backoff;

    /** How long this mail waits before it is sent, when it is queued and the call names no delay. */
    public static readonly delay?: Duration;

    /**
     * How long one attempt to build and send this mail may run when it
     * is queued. `null` means no limit.
     */
    public static readonly timeout?: Duration | null;

    /** What the send passed for this mail. Set once the mail is built, before any of its methods is called. */
    protected props!: PropsType;

    // Set with the props, by the framework that builds the mail.
    private links: MailLinks | null = null;

    /**
     * Gives a mail the framework has just built its props and what its
     * link helpers build links with. Called by the Mail module for every
     * mail it builds; application code never calls it.
     */
    public static prepare(mail: MailMessage<object>, props: object, links: MailLinks): void
    {
        mail.props = props;
        mail.links = links;
    }

    /** The subject line. A line break or control character in it becomes a space. */
    public abstract subject(): string | Promise<string>;

    /**
     * The HTML body: a mail view, or an `html` template for a short one.
     * `null`, which is what a mail that does not override this returns,
     * means the mail has no HTML body.
     */
    public html(): MailHtmlBody | null | Promise<MailHtmlBody | null>
    {
        return null;
    }

    /**
     * The plain-text body, usually written with the `text` tag. `null`,
     * which is what a mail that does not override this returns, means the
     * mail has no text body.
     */
    public text(): string | null | Promise<string | null>
    {
        return null;
    }

    /**
     * Who the mail is from, when it is not the sender `config/mail.ts`
     * names. A sender named on the send itself takes precedence.
     */
    public from(): MailAddressInput | null | Promise<MailAddressInput | null>
    {
        return null;
    }

    /** Who a reply goes to, when it is not the sender. A `replyTo()` on the send itself takes precedence. */
    public replyTo(): MailRecipients | null | Promise<MailRecipients | null>
    {
        return null;
    }

    /**
     * Headers the mail carries beside the standard ones, such as
     * `List-Unsubscribe`. A header the framework writes itself, such as
     * `Subject`, is refused here. An empty object, which is what a mail
     * that does not override this returns, means the mail adds no
     * headers of its own.
     */
    public headers(): MailHeaders | Promise<MailHeaders>
    {
        return {};
    }

    /**
     * The files the mail carries, each made with
     * `MailAttachment.fromPath()` or `MailAttachment.fromBytes()`. A file
     * named by its path is read when the mail is sent, which for a
     * queued mail is in the queue worker. An empty array, which is what
     * a mail that does not override this returns, means the mail has no
     * attachments.
     */
    public attachments(): readonly MailAttachment[] | Promise<readonly MailAttachment[]>
    {
        return [];
    }

    /** A link to the route registered under `name`, as a full URL on the app's address. */
    protected route(name: string, parameters?: RouteParameterMap): string
    {
        return this.requireLinks("route").route(name, parameters);
    }

    /** A link to a path within the application, as a full URL on the app's address. */
    protected url(path: string, query?: RouteParameterMap): string
    {
        return this.requireLinks("url").url(path, query);
    }

    /** A signed link to a named route, as a full URL: one that stops working if any part of it is changed. */
    protected signedRoute(name: string, parameters?: RouteParameterMap): string
    {
        return this.requireLinks("signedRoute").signedRoute(name, parameters);
    }

    /** A signed link that also stops working at `expiresAt`. */
    protected temporarySignedRoute(name: string, expiresAt: Instant, parameters?: RouteParameterMap): string
    {
        return this.requireLinks("temporarySignedRoute").temporarySignedRoute(name, expiresAt, parameters);
    }

    private requireLinks(helperName: string): MailLinks
    {
        if (this.links === null)
        {
            throw new MailHelperUnavailableError(
                helperName,
                "the mail is not ready to build links yet. A link helper works only inside subject(), html(), text() " +
                "and the mail's other methods, which the framework calls after it has built the mail. This happens " +
                "when the helper is called in the mail's constructor, or when the mail was built with new. Move the " +
                "call into one of those methods, and send the mail as send(MailClass, props)."
            );
        }

        return this.links;
    }
}
