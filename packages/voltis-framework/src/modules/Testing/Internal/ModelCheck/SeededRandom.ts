/**
 * A deterministic source of random choices for model checks: one seed
 * always gives the same sequence, on every platform, so a failing case
 * replays from its seed alone. The generator is mulberry32, a small
 * 32-bit generator whose output is spread well enough to drive test
 * sequences; it is no source of secrets.
 */
export class SeededRandom
{
    private state: number;

    /**
     * `seed` is a safe integer, taken modulo 2^32 as an unsigned one, so
     * -1 seeds as 2^32 - 1. Anything else — a fraction, NaN, an infinity
     * or a number past the safe integers — names no sequence and is
     * refused.
     */
    public constructor(seed: number)
    {
        if (Number.isSafeInteger(seed) === false)
        {
            throw new Error(`SeededRandom needs a whole seed, but was given ${seed}`);
        }

        this.state = seed >>> 0;
    }

    /** A whole number from 0 up to, but not including, `exclusiveUpperBound`. */
    public nextInteger(exclusiveUpperBound: number): number
    {
        if (Number.isSafeInteger(exclusiveUpperBound) === false || exclusiveUpperBound <= 0)
        {
            throw new Error(`nextInteger() needs a positive whole bound, but was given ${exclusiveUpperBound}`);
        }

        return Math.floor((this.nextUnsignedInteger() / 2 ** 32) * exclusiveUpperBound);
    }

    /** One of `choices`, each equally likely. */
    public pick<ChoiceType>(choices: readonly ChoiceType[]): ChoiceType
    {
        if (choices.length === 0)
        {
            throw new Error("pick() needs at least one choice");
        }

        return choices[this.nextInteger(choices.length)] as ChoiceType;
    }

    private nextUnsignedInteger(): number
    {
        this.state = (this.state + 0x6D2B79F5) >>> 0;

        let mixed = this.state;
        mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

        return (mixed ^ (mixed >>> 14)) >>> 0;
    }
}
