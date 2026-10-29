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

/**
 * One relation as the merge holds it, under its name in its place: the
 * relation its first mention named, which every later mention under
 * that name there must name too.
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
 * Merges the relation handles one load is given into the relations it
 * loads, by the relation itself — its `RelationNode`, one for each
 * relation a `relations()` call declares, which every handle of the
 * relation names: a relation named more than once, or through
 * relations nested under it, loads once, with every relation named
 * under it.
 *
 * A loaded relation fills the property named after it on each row, so
 * in each place of a load — among the relations it names at its top,
 * and among those under each relation — it holds one relation under
 * each name, and one set of that relation's rows. Two different
 * relations under one name in one place — handles from two
 * `relations()` calls, such as the relations of two repository objects:
 * another repository's beside this repository's own or its
 * `defaultWith`'s — are refused; and every mention of one relation must
 * agree on its narrowing — none narrowed, or all through the one handle
 * `where()` returned — and on whether `withTrashed()` asked for its
 * retired rows. Each refusal is a `QueryBuildError`, naming the
 * relation's path, before any SQL. The repository's `defaultWith`
 * counts as part of every load: a read loads it, and `load()` must
 * agree with it too, since the rows it loads onto may already hold the
 * defaults.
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
     * under it. A loaded relation fills the property named after it, so
     * the tree holds one entry per name in each place: at its top, and
     * under each entry. A step whose name is not in its place yet is
     * added; one already there is reused when the step names the same
     * relation — the same `RelationNode` — and both mentions ask for the
     * same rows: narrowed the same way (neither narrowed, or both
     * through the one handle `where()` returned) and both with, or both
     * without, the retired rows `withTrashed()` asks for. The property
     * holds one relation's rows, and one set of them, so a different
     * relation under the name in that place — one from another
     * repository object's relations — is refused with `QueryBuildError`,
     * and so is a mention that asks for other rows of the same relation.
     * The relation is compared first: only mentions of one relation can
     * disagree on its rows.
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
                else if (merged.node !== step.node)
                {
                    throw RelationRequest.nameConflict(step.node, merged.firstSource, source, operationName);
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
     * The refusal for two different relations under one name in one
     * place of a load, which would fill the one property named after
     * them. Two `relations()` calls declared them — two repository
     * objects' relations, two instances of one repository class included
     * when each declares its own, as a `relations` field initialiser
     * does — since one call holds one relation under each name in each
     * place. The defaults all come from the repository object's own
     * relations, so a conflict with them always has the call on its
     * other side: another repository object's relation under the name of
     * one the defaults load.
     */
    private static nameConflict(
        node: RelationNode,
        firstSource: MentionSource,
        laterSource: MentionSource,
        operationName: RelationCall
    ): QueryBuildError
    {
        if (firstSource === "defaults" || laterSource === "defaults")
        {
            return new QueryBuildError(
                `${operationName} asks for a relation named '${node.path}' that is not the one the repository's ` +
                `defaultWith loads under that name, ${RelationRequest.defaultsReach(operationName)}, and its property ` +
                `holds one set of rows. Pass a handle of this repository object's own relations for it (each instance ` +
                `of a repository class declares its own), or declare the other relation under a name of its own.`
            );
        }

        return new QueryBuildError(
            `${operationName} asks for two different relations named '${node.path}', from the relations of two ` +
            `repository objects, and the property they fill holds one set of rows. Pass the handles of one repository ` +
            `object's relations under that name (each instance of a repository class declares its own), or declare ` +
            `the other relation under a name of its own.`
        );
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
