import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import { PersistedSubject } from "#voltis/modules/Database/Orm/Internal/PersistedSubject";
import { RelationHandle } from "#voltis/modules/Database/Orm/Relations/RelationHandle";
import type { RelationNode } from "#voltis/modules/Database/Orm/Relations/RelationNode";
import type { AnyRelationHandle } from "#voltis/modules/Database/Orm/Types/AnyRelationHandle";
import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationCall } from "#voltis/modules/Database/Orm/Types/RelationCall";
import type { RelationNarrowing } from "#voltis/modules/Database/Orm/Types/RelationNarrowing";
import type { RequestedRelation } from "#voltis/modules/Database/Orm/Types/RequestedRelation";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";

/**
 * Where a mention of a relation came from: the call itself, or the
 * repository's `defaultWith`.
 */
type MentionSource = "call" | "defaults";

/**
 * One relation as the merge holds it, under its name in its place: the
 * relation its first mention named. Every later mention under that
 * name there is the same relation, or the merge refused it.
 */
type MergedRelation = {
    readonly node: RelationNode;
    readonly narrowing: RelationNarrowing | null;
    readonly includesRetiredRows: boolean;
    readonly firstSource: MentionSource;
    readonly nested: Map<string, MergedRelation>;
    isLoaded: boolean;
};

/**
 * The relation a name stands for on one table's rows across a whole
 * load, in whatever place the name is mentioned: the first mention to
 * take it.
 */
type NameClaim = {
    readonly node: RelationNode;
    readonly source: MentionSource;
};

/**
 * What one merge holds as it takes in a load's handles: the tree of
 * relations the load runs, and the claim on each name, for each table
 * the relations hang from.
 */
type RelationMerge = {
    readonly roots: Map<string, MergedRelation>;
    readonly claimsByTable: Map<TableDefinition, Map<string, NameClaim>>;
};

/**
 * Merges the relation handles one load is given into the relations it
 * loads: a relation named more than once, or through relations nested
 * under it, loads once, with every relation named under it.
 *
 * A loaded relation fills the property named after it, and a row two
 * paths reach is one object inside a request, so a load holds one
 * relation under each name on each table's rows, wherever in the load
 * the name is mentioned. Mentions of a name on one table's rows must
 * be the same relation (`RelationNode.isSameRelationAs()`), whichever
 * `relations()` call declared it; a different relation under the name
 * is refused, whether or not the rows overlap, since the check is made
 * at the call. Every mention of one relation must also agree, in each
 * place it is mentioned, on its narrowing — none narrowed, or all
 * through the one handle `where()` returned — and on whether
 * `withTrashed()` asked for its retired rows. Each refusal is a
 * `QueryBuildError`, naming the relation's path, before any SQL. The
 * repository's `defaultWith` counts as part of every load: a read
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
        const merge: RelationMerge = { roots: new Map(), claimsByTable: new Map() };

        if (options.loadsDefaults)
        {
            RelationRequest.mergeAll(merge, defaults, "defaults", true, options.operationName);
            RelationRequest.mergeAll(merge, handles, "call", true, options.operationName);
        }
        else
        {
            RelationRequest.mergeAll(merge, handles, "call", true, options.operationName);
            RelationRequest.mergeAll(merge, defaults, "defaults", false, options.operationName);
        }

        return RelationRequest.loadedOf(merge.roots, options.repositoryName);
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
     * under it. Each step first takes its name on the table it hangs
     * from, for the whole load: the first relation to take a name there
     * holds it, and a step naming a different relation — in this place
     * or another — is refused with `QueryBuildError`, since the
     * property holds one relation's rows. The tree then holds one entry
     * per name in each place: at its top, and under each entry. A step
     * whose name is not in its place yet is added; one already there is
     * reused once both mentions ask for the same rows: narrowed the same
     * way (neither narrowed, or both through the one handle `where()`
     * returned) and both with, or both without, the retired rows
     * `withTrashed()` asks for. A mention that asks for other rows of
     * the relation is refused with `QueryBuildError` too. The name is
     * taken first: only mentions of one relation can disagree on its
     * rows.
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
        merge: RelationMerge,
        handles: readonly AnyRelationHandle[],
        source: MentionSource,
        isLoaded: boolean,
        operationName: RelationCall
    ): void
    {
        for (const handle of handles)
        {
            let level = merge.roots;

            for (const step of [...handle.$parentSteps, handle.$step])
            {
                RelationRequest.claimName(merge.claimsByTable, step.node, source, operationName);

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
     * Takes `node`'s name on the table it hangs from, for the whole
     * load: the first mention to take a name holds it, and a later
     * mention must name the same relation, or the load is refused. The
     * claim is the load's, not a place's, so the same name under two
     * parents is checked as a name under one.
     */
    private static claimName(
        claimsByTable: Map<TableDefinition, Map<string, NameClaim>>,
        node: RelationNode,
        source: MentionSource,
        operationName: RelationCall
    ): void
    {
        const ownerDefinition = node.ownerTable.$definition;
        let claimsOnTable = claimsByTable.get(ownerDefinition);

        if (claimsOnTable === undefined)
        {
            claimsOnTable = new Map();
            claimsByTable.set(ownerDefinition, claimsOnTable);
        }

        const claim = claimsOnTable.get(node.name);

        if (claim === undefined)
        {
            claimsOnTable.set(node.name, { node: node, source: source });
        }
        else if (claim.node.isSameRelationAs(node) === false)
        {
            throw RelationRequest.nameConflict(claim, { node: node, source: source }, operationName);
        }
    }

    /**
     * The refusal for two different relations under one name on one
     * table's rows, which would fill the one property named after them.
     * `first` took the name; `later` names another relation under it,
     * in the same place of the load or another, so the message names
     * both paths when they differ.
     */
    private static nameConflict(first: NameClaim, later: NameClaim, operationName: RelationCall): QueryBuildError
    {
        const firstPath = first.node.path;
        const laterPath = later.node.path;
        const ownerName = PersistedSubject.tableNameOf(later.node.ownerTable.$definition);
        const subject = firstPath === laterPath
            ? `'${laterPath}'`
            : `'${later.node.name}' on the rows of '${ownerName}' ('${firstPath}' and '${laterPath}')`;

        return new QueryBuildError(
            `${operationName} asks for two different relations named ${subject}, and the property they fill holds one ` +
            `set of rows.${RelationRequest.defaultsSentence(first.source, later.source, operationName)} Two relations ` +
            `are one only when they are the same kind, hang from the same table, relate the same table and are ` +
            `declared with the same foreign key or pivot. Declare one of them under a name of its own.`
        );
    }

    /**
     * The sentence saying `defaultWith` is behind a conflict, with the
     * leading space it joins on, or none when both mentions came from
     * the call.
     */
    private static defaultsSentence(firstSource: MentionSource, laterSource: MentionSource, operationName: RelationCall): string
    {
        const isFirstFromDefaults = firstSource === "defaults";
        const isLaterFromDefaults = laterSource === "defaults";

        if (isFirstFromDefaults && isLaterFromDefaults)
        {
            return " The repository's defaultWith names both of them.";
        }

        if (isFirstFromDefaults || isLaterFromDefaults)
        {
            return ` The repository's defaultWith names one of them, ${RelationRequest.defaultsReach(operationName)}.`;
        }

        return "";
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
                `${operationName} asks for the relation '${node.path}' ${asked} from the repository's defaultWith, ` +
                `${RelationRequest.defaultsReach(operationName)}, and its property holds one set of rows. Load it as ` +
                `defaultWith does, or take it out of defaultWith.`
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

    /**
     * Why a conflict with `defaultWith` matters, as the refusals name it:
     * every read loads the defaults, so a `with()` view includes them,
     * and the rows `load()` is handed may hold them already.
     */
    private static defaultsReach(operationName: RelationCall): string
    {
        return operationName === "load()"
            ? "which every read loads, so the rows load() is handed may hold it already"
            : "which every load includes";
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
