import { ViewStackReason } from "#voltis/modules/View/Enums/ViewStackReason";
import { ViewStackError } from "#voltis/modules/View/Errors/ViewStackError";
import type { ViewStack } from "#voltis/modules/View/Types/ViewStack";

/**
 * The stacks of one page render: where each was placed, and what was
 * pushed to it.
 *
 * A layout writes its `<head>` before the views inside its `<body>` have
 * rendered, so what they push cannot be written as the page goes. A
 * placed stack therefore reserves one part of the page's output, and the
 * part is filled when the whole page has rendered.
 */
export class ViewStacks
{
    public static readonly displayName: string = "ViewStacks";

    // What separates one pushed piece from the next where a stack is written.
    private static readonly PIECE_SEPARATOR: string = "\n";

    private readonly stacksByName: Map<string, ViewStack> = new Map();

    /**
     * Refuse a stack name that is not text, or is empty. `origin` is the
     * view that gave it, for the error.
     */
    public static requireName(stackName: unknown, origin: string): string
    {
        if (typeof stackName !== "string" || stackName === "")
        {
            throw new ViewStackError(
                ViewStackReason.InvalidName,
                typeof stackName === "string" ? "an empty name" : `a value of type ${typeof stackName}`,
                origin
            );
        }

        return stackName;
    }

    /**
     * Record that the stack is written at `outputPartIndex`, the part of
     * the page's output reserved for it. A stack is placed once.
     */
    public place(stackName: string, outputPartIndex: number, origin: string): void
    {
        const stack = this.stackNamed(stackName);

        if (stack.outputPartIndex !== null)
        {
            throw new ViewStackError(ViewStackReason.PlacedTwice, stackName, origin);
        }

        stack.outputPartIndex = outputPartIndex;
    }

    /**
     * Add one rendered piece to a stack. A piece identical to one the
     * stack already holds is left out, so a component used many times in
     * a page adds its stylesheet once.
     */
    public add(stackName: string, renderedPiece: string, origin: string): void
    {
        const stack = this.stackNamed(stackName);

        if (stack.firstPushedBy === null)
        {
            stack.firstPushedBy = origin;
        }

        if (stack.seenPieces.has(renderedPiece))
        {
            return;
        }

        stack.seenPieces.add(renderedPiece);
        stack.pieces.push(renderedPiece);
    }

    /**
     * Write each stack's pieces into the part of `outputParts` reserved
     * for it, in the order they were pushed. Called once, when the page
     * has rendered. A stack that was pushed to and never placed throws.
     */
    public fill(outputParts: string[]): void
    {
        for (const [stackName, stack] of this.stacksByName)
        {
            if (stack.outputPartIndex === null)
            {
                // A stack exists only once it is placed or pushed to, and
                // this one was not placed, so it was pushed to.
                throw new ViewStackError(ViewStackReason.NothingPlaced, stackName, stack.firstPushedBy ?? "A view");
            }

            outputParts[stack.outputPartIndex] = stack.pieces.join(ViewStacks.PIECE_SEPARATOR);
        }
    }

    private stackNamed(stackName: string): ViewStack
    {
        const knownStack = this.stacksByName.get(stackName);

        if (knownStack !== undefined)
        {
            return knownStack;
        }

        const newStack: ViewStack = { outputPartIndex: null, firstPushedBy: null, pieces: [], seenPieces: new Set() };

        this.stacksByName.set(stackName, newStack);

        return newStack;
    }
}
