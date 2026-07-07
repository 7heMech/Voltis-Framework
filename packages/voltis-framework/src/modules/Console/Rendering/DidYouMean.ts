/**
 * "Did you mean X?" suggestions for unknown command names.
 *
 * Two signals, merged closest-first with at most three results:
 * namespace completion (input `key` suggests every `key:*` command)
 * and Levenshtein distance within `max(1, floor(length / 3))` — close
 * enough to be a typo, far enough to be worth suggesting.
 */
export class DidYouMean
{
    public static readonly displayName: string = "DidYouMean";

    private static readonly MAXIMUM_SUGGESTIONS = 3;

    public static suggest(input: string, candidates: readonly string[]): readonly string[]
    {
        const namespaceCompletions = candidates.filter((candidate) => candidate.startsWith(`${input}:`));

        const distanceThreshold = Math.max(1, Math.floor(input.length / 3));

        // Levenshtein distance is lower-bounded by the length
        // difference, so an input longer than every candidate by more
        // than the threshold can never produce a near-miss — skip the
        // O(input × candidate) scans entirely. Argv is user-controlled
        // and can be enormous; command names are short.
        const longestCandidateLength = candidates.reduce(
            (longestSoFar, candidate) => Math.max(longestSoFar, candidate.length),
            0
        );

        if (input.length - longestCandidateLength > distanceThreshold)
        {
            return [...namespaceCompletions.sort()].slice(0, DidYouMean.MAXIMUM_SUGGESTIONS);
        }

        const closeMatches = candidates
            .filter((candidate) => namespaceCompletions.includes(candidate) === false)
            .map((candidate) => ({
                candidate: candidate,
                distance: DidYouMean.levenshteinDistance(input, candidate),
            }))
            .filter((scored) => scored.distance <= distanceThreshold)
            .sort((left, right) => left.distance - right.distance)
            .map((scored) => scored.candidate);

        return [...namespaceCompletions.sort(), ...closeMatches].slice(0, DidYouMean.MAXIMUM_SUGGESTIONS);
    }

    /** Two-row dynamic-programming Levenshtein — O(min(a,b)) memory. */
    private static levenshteinDistance(first: string, second: string): number
    {
        if (first === second)
        {
            return 0;
        }

        if (first.length === 0)
        {
            return second.length;
        }

        if (second.length === 0)
        {
            return first.length;
        }

        let previousRow: number[] = Array.from({ length: second.length + 1 }, (_, columnIndex) => columnIndex);

        for (let rowIndex = 1; rowIndex <= first.length; rowIndex += 1)
        {
            const currentRow: number[] = [rowIndex];

            for (let columnIndex = 1; columnIndex <= second.length; columnIndex += 1)
            {
                const substitutionCost = first[rowIndex - 1] === second[columnIndex - 1] ? 0 : 1;

                currentRow.push(Math.min(
                    (currentRow[columnIndex - 1] as number) + 1,
                    (previousRow[columnIndex] as number) + 1,
                    (previousRow[columnIndex - 1] as number) + substitutionCost
                ));
            }

            previousRow = currentRow;
        }

        return previousRow[second.length] as number;
    }
}
