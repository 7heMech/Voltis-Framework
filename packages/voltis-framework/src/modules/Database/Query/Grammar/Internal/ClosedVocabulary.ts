import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";

/**
 * Fail-closed emission for every operator, function name, join kind,
 * direction and keyword the grammar writes: a value is emitted only
 * after it is found in its as-const vocabulary, so a JavaScript caller
 * who hand-builds a node with text outside the vocabulary fails here,
 * inside the grammar — the `PostgresDialect` isolation-keyword pattern
 * applied to every vocabulary at once. The vocabularies' values ARE
 * the SQL spellings, which is why the check returns the value itself.
 */
export class ClosedVocabulary
{
    private static readonly membersByVocabulary = new WeakMap<object, ReadonlySet<string>>();

    public static require<Vocabulary extends Record<string, string>>(
        vocabulary: Vocabulary,
        value: Vocabulary[keyof Vocabulary],
        what: string
    ): Vocabulary[keyof Vocabulary]
    {
        if (ClosedVocabulary.membersOf(vocabulary).has(value) === false)
        {
            throw new QueryBuildError(`'${String(value)}' is not a ${what} the grammar can emit`);
        }

        return value;
    }

    private static membersOf(vocabulary: Record<string, string>): ReadonlySet<string>
    {
        const memoised = ClosedVocabulary.membersByVocabulary.get(vocabulary);

        if (memoised !== undefined)
        {
            return memoised;
        }

        const members = new Set(Object.values(vocabulary));

        ClosedVocabulary.membersByVocabulary.set(vocabulary, members);

        return members;
    }
}
