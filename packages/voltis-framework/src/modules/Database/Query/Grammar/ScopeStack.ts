import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import type { CteNode } from "@voltis/modules/Database/Query/Ast/SourceNode";
import type { ScopeFrame } from "@voltis/modules/Database/Query/Grammar/Types/ScopeFrame";

/**
 * The aliases visible at the current point of emission, one frame per
 * statement level: an inner statement sees every outer frame — which
 * is what makes a correlated subquery resolve its outer references
 * with no ceremony — and a `column` node naming an alias no frame
 * provides is refused before any text is emitted, naming the alias.
 *
 * Deliberately permissive about ORDER within a level (a join's `on`
 * may name a later source; a non-lateral subquery source may name an
 * outer alias): the server rejects those shapes itself, loudly. The
 * check here catches the silent class — a reference to a table the
 * query never joined, which the type system already refuses and a
 * JavaScript caller could still produce.
 *
 * An UNRESTRICTED stack is what a spliced expression compiles under:
 * inside a tagged template the enclosing text defines the sources, and
 * the grammar cannot see them.
 */
export class ScopeStack
{
    private readonly frames: ScopeFrame[] = [];

    private constructor(private readonly isRestricted: boolean, outerAliases: readonly string[])
    {
        if (outerAliases.length > 0)
        {
            this.frames.push(ScopeStack.frame({ aliases: outerAliases }));
        }
    }

    public static restricted(outerAliases: readonly string[] = []): ScopeStack
    {
        return new ScopeStack(true, outerAliases);
    }

    public static unrestricted(): ScopeStack
    {
        return new ScopeStack(false, []);
    }

    public static frame(names: {
        readonly aliases?: readonly string[];
        readonly ctes?: readonly CteNode[];
        readonly windowNames?: readonly string[];
        readonly allowsExcluded?: boolean;
        readonly allowsMergeAction?: boolean;
    }): ScopeFrame
    {
        return {
            aliases: new Set(names.aliases ?? []),
            ctes: new Map((names.ctes ?? []).map((cte) => [cte.name, cte])),
            windowNames: new Set(names.windowNames ?? []),
            allowsExcluded: names.allowsExcluded ?? false,
            allowsMergeAction: names.allowsMergeAction ?? false,
        };
    }

    /** Runs the emission with the frame pushed, popping it however the emission ends. */
    public within<Result>(frame: ScopeFrame, emit: () => Result): Result
    {
        this.frames.push(frame);

        try
        {
            return emit();
        }
        finally
        {
            this.frames.pop();
        }
    }

    public requireVisible(alias: string): void
    {
        if (this.isRestricted === false || this.frames.some((frame) => frame.aliases.has(alias) || frame.ctes.has(alias)))
        {
            return;
        }

        throw new QueryBuildError(
            `the query references '${alias}', but no source in scope is called that — ${this.describeVisibleAliases()}`
        );
    }

    /** The named query an enclosing `with` clause declares under this name — innermost first — or `null`; a source under that alias is emitted as the bare name and expands from the declaration. */
    public cteNamed(name: string): CteNode | null
    {
        for (let frameIndex = this.frames.length - 1; frameIndex >= 0; frameIndex -= 1)
        {
            const cte = this.frames[frameIndex].ctes.get(name);

            if (cte !== undefined)
            {
                return cte;
            }
        }

        return null;
    }

    public isWindowName(name: string): boolean
    {
        return this.frames.some((frame) => frame.windowNames.has(name));
    }

    public get allowsExcluded(): boolean
    {
        return this.isRestricted === false || this.frames.some((frame) => frame.allowsExcluded);
    }

    public get allowsMergeAction(): boolean
    {
        return this.isRestricted === false || this.frames.some((frame) => frame.allowsMergeAction);
    }

    private describeVisibleAliases(): string
    {
        const visible = [...new Set(this.frames.flatMap((frame) => [...frame.aliases, ...frame.ctes.keys()]))];

        return visible.length === 0
            ? "the statement has no sources"
            : `in scope: ${visible.map((alias) => `'${alias}'`).join(", ")}`;
    }
}
