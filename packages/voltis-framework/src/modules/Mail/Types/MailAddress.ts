/**
 * One address a mail is sent to or from, as the Mail module holds it: the
 * address checked, and the name normalised or `null` when there is none.
 */
export type MailAddress = {
    readonly address: string;
    readonly name: string | null;
};
