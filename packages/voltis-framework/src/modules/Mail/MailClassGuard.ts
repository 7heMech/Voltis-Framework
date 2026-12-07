import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";
import { InvalidMailClassReason } from "@voltis/modules/Mail/Enums/InvalidMailClassReason";
import { InvalidMailClassError } from "@voltis/modules/Mail/Errors/InvalidMailClassError";
import { MailProtocol } from "@voltis/modules/Mail/MailProtocol";
import type { MailClass } from "@voltis/modules/Mail/Types/MailClass";
import type { PlacedMailClass } from "@voltis/modules/Mail/Types/PlacedMailClass";

/**
 * The checks a class passes before it is built and sent as a mail.
 *
 * Beside the mail brand and a transient lifetime, it requires the class
 * to be one the container can find again by its key alone. That is what a
 * built app does for every class it builds, and what a queue worker does
 * for a queued mail. In development the container is more forgiving: it
 * finds a class by its name, and builds one it has never scanned with no
 * arguments. A mail class that passed there and failed in a build would
 * be found out only in production, so the stricter rule is applied
 * everywhere, for a mail sent at once as for one that is queued.
 */
export class MailClassGuard
{
    public static readonly displayName: string = "MailClassGuard";

    /** `candidate` as a mail class the container can build, or the reason it is not one. */
    public static async requireSendable(serviceContainer: ServiceContainer, candidate: unknown): Promise<PlacedMailClass>
    {
        const placedMailClass = MailClassGuard.requirePlaced(serviceContainer, candidate);

        // In development the container places a class by its name, so a
        // class it never scanned that shares its name with one scanned
        // class is placed under that other class's key. Loading the key
        // and comparing refuses it, as a build does.
        const loadedConstructor: unknown = await serviceContainer.loadConstructorByClassKey(placedMailClass.classKey);

        if (loadedConstructor !== placedMailClass.mailClass)
        {
            throw new InvalidMailClassError(readConstructorName(placedMailClass.mailClass), InvalidMailClassReason.Unscanned);
        }

        return placedMailClass;
    }

    /**
     * The checks of `requireSendable()` that load nothing: the mail
     * brand, a transient lifetime, and a place among the classes the
     * container scanned. It is for a check that cannot wait, such as
     * one made as the server starts. A class that passes it is still
     * checked in full when it is sent.
     */
    public static requirePlaced(serviceContainer: ServiceContainer, candidate: unknown): PlacedMailClass
    {
        const mailClass = MailClassGuard.requireMailClass(candidate);
        const lifetime = serviceContainer.findRegisteredLifetime(mailClass);

        if (lifetime !== null && lifetime !== Lifetime.TRANSIENT)
        {
            throw new InvalidMailClassError(readConstructorName(mailClass), InvalidMailClassReason.NotTransient);
        }

        const placement = serviceContainer.placementOf(mailClass as unknown as ServiceConstructor);

        if (placement.outcome === "ambiguous")
        {
            throw new InvalidMailClassError(readConstructorName(mailClass), InvalidMailClassReason.Ambiguous);
        }
        else if (placement.outcome === "unexported")
        {
            throw new InvalidMailClassError(placement.metadata.className, InvalidMailClassReason.Unexported);
        }
        else if (placement.outcome === "unscanned")
        {
            throw new InvalidMailClassError(readConstructorName(mailClass), InvalidMailClassReason.Unscanned);
        }

        return {
            mailClass: mailClass,
            classKey: placement.metadata.classKey,
            className: placement.metadata.className,
        };
    }

    private static requireMailClass(candidate: unknown): MailClass
    {
        if (MailProtocol.isMailClass(candidate))
        {
            return candidate as MailClass;
        }

        if (MailProtocol.isMailInstance(candidate))
        {
            throw new InvalidMailClassError(
                readConstructorName((candidate as { constructor: unknown }).constructor),
                InvalidMailClassReason.Instance
            );
        }

        throw new InvalidMailClassError(
            typeof candidate === "function" ? readConstructorName(candidate) : `a value of type ${typeof candidate}`,
            InvalidMailClassReason.NotAMailClass
        );
    }
}
