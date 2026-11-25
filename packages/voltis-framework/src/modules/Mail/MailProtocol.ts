/**
 * The marks the Mail module recognises its own classes by. Registry
 * symbols, so a mail class is recognised across copies of this module,
 * where `instanceof` would not hold, and by its own mark, never by its
 * name, which a minifier changes.
 */
export class MailProtocol
{
    public static readonly displayName: string = "MailProtocol";

    /** Carried by `MailMessage` and every class that extends it. */
    public static readonly MAIL_BRAND: unique symbol = Symbol.for("voltis.framework.MailProtocol.mail");

    /** Whether `value` is a mail class: `MailMessage` or a subclass of it. */
    public static isMailClass(value: unknown): boolean
    {
        return typeof value === "function" && Reflect.get(value, MailProtocol.MAIL_BRAND) === true;
    }

    /** Whether `value` is a mail already built: an instance of a mail class. */
    public static isMailInstance(value: unknown): boolean
    {
        return typeof value === "object"
            && value !== null
            && MailProtocol.isMailClass((value as { constructor?: unknown }).constructor);
    }
}
