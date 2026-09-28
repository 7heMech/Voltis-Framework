/**
 * One node of the check trie: the checks keyed by their next key part,
 * and the outcome of the check whose key ends here.
 */
type CheckKeyNode = {
    readonly children: Map<unknown, CheckKeyNode>;
    outcome: Promise<boolean> | null;
};

/**
 * State that lasts one validation run. `SchemaValidator.runWithMessages`
 * — which every entry point passes through — creates one per run, and
 * the `ValidationContext` carries it into nested schemas and array
 * items; nothing reuses it across runs or requests.
 *
 * It holds the database checks already started in the run, so an
 * identical check runs one query and every caller shares its outcome:
 * an array holding the same id twice queries it once, and two fields
 * carrying the same `.unique(users.email)` share a query when their
 * values match. A check that fails fails every caller the same way.
 *
 * A check's key is a list of parts compared the way a `Map` compares
 * keys — objects by identity (so two separately built but equal
 * `where` expressions are two checks), strings by value (`"__proto__"`
 * is an ordinary key), and `0` and `-0` as one value.
 */
export class ValidationRun
{
    private readonly databaseChecks: CheckKeyNode = { children: new Map(), outcome: null };

    /**
     * The outcome of the check keyed by `keyParts` — started by
     * `runCheck` the first time the key is seen in this run, and shared
     * by every later caller.
     */
    public shareDatabaseCheck(keyParts: readonly unknown[], runCheck: () => Promise<boolean>): Promise<boolean>
    {
        let node = this.databaseChecks;

        for (const keyPart of keyParts)
        {
            let child = node.children.get(keyPart);

            if (child === undefined)
            {
                child = { children: new Map(), outcome: null };
                node.children.set(keyPart, child);
            }

            node = child;
        }

        if (node.outcome === null)
        {
            node.outcome = runCheck();
        }

        return node.outcome;
    }
}
