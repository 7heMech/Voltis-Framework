/**
 * Why something handed to `send()` or `queue()` as a mail class cannot be
 * used as one, which an `InvalidMailClassError` names:
 *
 * - `NotAMailClass`: it is not a class that extends `MailMessage`.
 * - `Instance`: it is a mail built with `new`. The container builds a
 *   mail, so a send names the class and passes its props.
 * - `NotTransient`: it is bound as a singleton or request-scoped, and one
 *   instance could not hold each mail's props.
 * - `Unexported`: its file does not export it, so a built app could not
 *   find it.
 * - `Unscanned`: it is declared outside the folders the app's classes are
 *   read from (`modules/` and `shared/`).
 * - `Ambiguous`: more than one class of its name was found, and they
 *   cannot be told apart.
 * - `NoLongerFound`: a queued mail names a class this application no
 *   longer has where the mail was queued from: it was moved, renamed or
 *   removed after the mail was queued, or the worker runs older code.
 */
export const InvalidMailClassReason = {
    NotAMailClass: "not-a-mail-class",
    Instance: "instance",
    NotTransient: "not-transient",
    Unexported: "unexported",
    Unscanned: "unscanned",
    Ambiguous: "ambiguous",
    NoLongerFound: "no-longer-found",
} as const;

export type InvalidMailClassReason = typeof InvalidMailClassReason[keyof typeof InvalidMailClassReason];
