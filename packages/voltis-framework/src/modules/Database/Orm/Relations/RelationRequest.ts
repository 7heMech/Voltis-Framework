import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import { RelationHandle } from "@voltis/modules/Database/Orm/Relations/RelationHandle";
import type { RelationNode } from "@voltis/modules/Database/Orm/Relations/RelationNode";
import type { AnyRelationHandle } from "@voltis/modules/Database/Orm/Types/AnyRelationHandle";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationCall } from "@voltis/modules/Database/Orm/Types/RelationCall";
import type { RelationNarrowing } from "@voltis/modules/Database/Orm/Types/RelationNarrowing";
import type { RequestedRelation } from "@voltis/modules/Database/Orm/Types/RequestedRelation";

/**
 * Where a mention of a relation came from: the call itself, or the
 * repository's `defaultWith`.
 */
type MentionSource = "call" | "defaults";

/** One relation as the merge holds it, under its name at its level. */
type MergedRelation = {
    readonly node: RelationNode;
    readonly narrowing: RelationNarrowing | null;
    readonly includesRetiredRows: boolean;
    readonly firstSource: MentionSource;
    readonly nested: Map<string, MergedRelation>;
    isLoaded: boolean;
};

/**
 * Merges the relation handles one load is given into the relations it
 * loads: a relation named more than once, or through relations nested
 * under it, loads once, with every relation named under it.
 *
 * A loaded relation fills one property on each row, so a load cannot
 * ask for two different sets of one relation's rows: every mention of
 * a relation must agree on its narrowing — none narrowed, or all
 * through the one handle `where()` returned — and on whether
 * `withTrashed()` asked for its retired rows. A disagreement is refused
 * with `QueryBuildError`, naming the relation's path, before any SQL.
 * The repository's `defaultWith` counts as part of every load: a read
 * loads it, and `load()` must agree with it too, since the rows it
 * loads onto may already hold the defaults.
 *
 * Every relation a load runs has its foreign keys worked out as the
 * load is built, so a relation the schema does not support is refused
 * before any SQL, whether or not the read finds rows.
 */
export class RelationRequest
{
    public static readonly displayName: string = "RelationRequest";

    /**
     * The handles a call was given, checked: each must be a relation
     * handle whose path starts from `ownerTable`. Refused with
     * `QueryBuildError` otherwise, naming the call, never a value.
     */
    public static requireHandles(
        values: readonly unknown[],
        ownerTable: AnyTable,
        operationName: RelationCall
    ): readonly AnyRelationHandle[]
    {
        return values.map((value) => RelationRequest.requireHandle(value, ownerTable, operationName));
    }

    /** One handle a call was given, checked as `requireHandles()` checks each. */
    public static requireHandle(value: unknown, ownerTable: AnyTable, operationName: RelationCall): AnyRelationHandle
    {
        if (value instanceof RelationHandle)
        {
            return RelationRequest.requireStartsFrom(value, ownerTable, operationName);
        }

        throw new QueryBuildError(
            `${operationName} takes relation handles from a repository's relations, such as ` +
            `relations.author, and was handed ${RelationRequest.describeKind(value)}`
        );
    }

    /**
     * The relations a load runs, in the order first named: `handles`,
     * with the repository's `defaults` before them when `loadsDefaults`
     * — a read — or checked for agreement without being loaded — a
     * `load()`. `repositoryName` names the repository in the refusal a
     * relation the schema does not support gets.
     */
    public static build(
        handles: readonly AnyRelationHandle[],
        defaults: readonly AnyRelationHandle[],
        options: { readonly loadsDefaults: boolean; readonly operationName: RelationCall; readonly repositoryName: string }
    ): readonly RequestedRelation[]
    {
        const roots = new Map<string, MergedRelation>();

        if (options.loadsDefaults)
        {
            RelationRequest.mergeAll(roots, defaults, "defaults", true, options.operationName);
            RelationRequest.mergeAll(roots, handles, "call", true, options.operationName);
        }
        else
        {
            RelationRequest.mergeAll(roots, handles, "call", true, options.operationName);
            RelationRequest.mergeAll(roots, defaults, "defaults", false, options.operationName);
        }

        return RelationRequest.loadedOf(roots, options.repositoryName);
    }

    private static requireStartsFrom(
        handle: AnyRelationHandle,
        ownerTable: AnyTable,
        operationName: RelationCall
    ): AnyRelationHandle
    {
        if (handle.$set.$owner.$definition !== ownerTable.$definition)
        {
            const ownerName = PersistedSubject.tableNameOf(ownerTable.$definition);

            throw new QueryBuildError(
                `${operationName} on a repository of '${ownerName}' takes relations that start from '${ownerName}', ` +
                `and was handed the relation '${handle.$step.node.path}', which starts from ` +
                `'${PersistedSubject.tableNameOf(handle.$set.$owner.$definition)}'`
            );
        }

        return handle;
    }

    /**
     * Adds each handle's path to the tree of relations a load will run,
     * so a relation named several times — directly, or on the way to a
     * relation nested under it — appears in the tree once, with every
     * relation named under it.
     *
     * A handle is a path from the repository's table, one step per
     * relation: `comments.author` is the `comments` step, then `author`
     * under it. The tree holds one entry per relation name at each
     * level. A step whose relation is not in the tree yet is added; one
     * already there is reused, once both mentions are found to ask for
     * the same rows — narrowed the same way (neither narrowed, or both
     * through the one handle `where()` returned) and both with, or both
     * without, the retired rows `withTrashed()` asks for. A loaded
     * relation fills one property on each row, so it cannot hold two
     * different sets: a mention that asks for other rows is refused with
     * `QueryBuildError`.
     *
     * `source` says where the handles came from — the call itself, or
     * the repository's `defaultWith` — for that refusal's message.
     * `isLoaded` says whether the load runs them: `false` adds them only
     * to be checked, as `load()` does with the defaults.
     *
     * ```ts
     * // with(relations.comments.author, relations.comments.post, relations.tags)
     * // builds the tree:
     * //   comments
     * //     author
     * //     post
     * //   tags
     * ```
     */
    private static mergeAll(
        roots: Map<string, MergedRelation>,
        handles: readonly AnyRelationHandle[],
        source: MentionSource,
        isLoaded: boolean,
        operationName: RelationCall
    ): void
    {
        for (const handle of handles)
        {
            let level = roots;

            for (const step of [...handle.$parentSteps, handle.$step])
            {
                let merged = level.get(step.node.name);

                if (merged === undefined)
                {
                    merged = {
                        node: step.node,
                        narrowing: step.narrowing,
                        includesRetiredRows: step.includesRetiredRows,
                        firstSource: source,
                        nested: new Map(),
                        isLoaded: false,
                    };
                    level.set(step.node.name, merged);
                }
                else if (merged.narrowing !== step.narrowing)
                {
                    throw RelationRequest.mentionConflict(step.node, "narrowing", merged.firstSource, source, operationName);
                }
                else if (merged.includesRetiredRows !== step.includesRetiredRows)
                {
                    throw RelationRequest.mentionConflict(step.node, "retired rows", merged.firstSource, source, operationName);
                }

                merged.isLoaded = merged.isLoaded || isLoaded;
                level = merged.nested;
            }
        }
    }

    /**
     * The merged relations a load runs, at every level, leaving out those
     * only checked for agreement, each with its foreign keys worked out.
     */
    private static loadedOf(level: ReadonlyMap<string, MergedRelation>, repositoryName: string): readonly RequestedRelation[]
    {
        return [...level.values()]
            .filter((merged) => merged.isLoaded)
            .map((merged) =>
            {
                merged.node.resolve(repositoryName);

                return {
                    node: merged.node,
                    narrowing: merged.narrowing,
                    includesRetiredRows: merged.includesRetiredRows,
                    nested: RelationRequest.loadedOf(merged.nested, repositoryName),
                };
            });
    }

    /**
     * The refusal for two mentions of one relation that ask for different
     * rows: narrowed differently, or one with its retired rows and one
     * without.
     */
    private static mentionConflict(
        node: RelationNode,
        difference: "narrowing" | "retired rows",
        firstSource: MentionSource,
        laterSource: MentionSource,
        operationName: RelationCall
    ): QueryBuildError
    {
        if (firstSource === "defaults" || laterSource === "defaults")
        {
            const asked = difference === "narrowing" ? "narrowed differently" : "with or without its retired rows differently";

            return new QueryBuildError(
                `${operationName} asks for the relation '${node.path}' ${asked} from the repository's defaultWith, which ` +
                `every load includes, and its property holds one set of rows. Load it as defaultWith does, or take it ` +
                `out of defaultWith.`
            );
        }

        if (difference === "narrowing")
        {
            return new QueryBuildError(
                `${operationName} asks for the relation '${node.path}' with two different narrowings, and its property ` +
                `holds one set of rows. Narrow it once and pass that handle, and the handles nested under it, ` +
                `wherever the relation is named.`
            );
        }

        return new QueryBuildError(
            `${operationName} asks for the relation '${node.path}' both with and without its retired rows, and its ` +
            `property holds one set of rows. Ask for it with withTrashed() wherever it is named, or nowhere.`
        );
    }

    private static describeKind(value: unknown): string
    {
        if (value === null)
        {
            return "null";
        }

        if (typeof value === "object")
        {
            return "an object that is not a relation handle";
        }

        return `a value of type ${typeof value}`;
    }
}
