/**
 * A request's address as a log may hold it: with the value of every
 * query parameter that may carry a secret replaced.
 *
 * A link the application mails out carries a one-time token in its
 * query (`?token=…`), and a signed URL carries its signature there. An
 * error report names the address of the request that failed, so without
 * this the token of a reset link that met an error would sit in the log
 * for as long as the log is kept.
 *
 * A parameter is hidden by its name: one that contains `token`,
 * `password`, `secret` or `signature`, whatever its case, so
 * `reset_token` and `user[password]` are hidden with `token` and
 * `password`. The parameter's name, the path and every other parameter
 * are kept as they were sent.
 */
export class LoggedRequestAddress
{
    public static readonly displayName: string = "LoggedRequestAddress";

    /** What a query parameter's name contains when its value may be a secret, in lower case. */
    private static readonly SECRET_NAME_PARTS: readonly string[] = ["token", "password", "secret", "signature"];

    /** What a hidden value is replaced with. */
    public static readonly HIDDEN_VALUE: string = "[hidden]";

    /**
     * `address` with its secret query values replaced. `address` is a
     * path with its query, or a full URL: everything up to the first `?`
     * is kept as it is.
     */
    public static hidingSecrets(address: string): string
    {
        const queryStart = address.indexOf("?");

        if (queryStart === -1)
        {
            return address;
        }

        const query = address.slice(queryStart + 1);
        const queryWithSecretsHidden = query
            .split("&")
            .map((parameter) => LoggedRequestAddress.hidingSecretValue(parameter))
            .join("&");

        return `${address.slice(0, queryStart + 1)}${queryWithSecretsHidden}`;
    }

    /** One `name=value` pair of a query, with its value replaced when its name marks it as a secret. */
    private static hidingSecretValue(parameter: string): string
    {
        const valueStart = parameter.indexOf("=");

        if (valueStart === -1)
        {
            return parameter;
        }

        const sentName = parameter.slice(0, valueStart);
        const lowerCaseName = LoggedRequestAddress.decodeName(sentName).toLowerCase();
        const mayCarrySecret = LoggedRequestAddress.SECRET_NAME_PARTS.some((namePart) => lowerCaseName.includes(namePart));

        return mayCarrySecret ? `${sentName}=${LoggedRequestAddress.HIDDEN_VALUE}` : parameter;
    }

    /**
     * A parameter's name as the query parser reads it, so a name written
     * with percent escapes (`%74oken`) is judged as the name it stands
     * for. A name whose escapes cannot be decoded is judged as it was
     * sent.
     */
    private static decodeName(sentName: string): string
    {
        try
        {
            return decodeURIComponent(sentName.replaceAll("+", " "));
        }
        catch (decodeError)
        {
            // `decodeURIComponent` throws `URIError` for a malformed escape
            // and nothing else. Such a name names no parameter the
            // application reads, and is judged by the text it was sent as.
            if (decodeError instanceof URIError)
            {
                return sentName;
            }

            throw decodeError;
        }
    }
}
