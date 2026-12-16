import type { MailClass } from "#voltis/modules/Mail/Types/MailClass";

/**
 * A mail class `MailClassGuard` has passed: the class, the key the
 * container finds it again by, and its name as its source declares it,
 * which minification does not change.
 */
export type PlacedMailClass = {
    readonly mailClass: MailClass;
    readonly classKey: string;
    readonly className: string;
};
