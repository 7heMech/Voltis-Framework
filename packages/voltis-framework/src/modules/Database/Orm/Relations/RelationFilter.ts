import { QueryBuildError } from "@voltis/modules/Database/Errors/QueryBuildError";
import { getGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { AnyRelationHandle } from "@voltis/modules/Database/Orm/Types/AnyRelationHandle";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { HandleStep } from "@voltis/modules/Database/Orm/Types/HandleStep";
import type { RelationCall } from "@voltis/modules/Database/Orm/Types/RelationCall";
import type { RepositoryQueryState } from "@voltis/modules/Database/Orm/Types/RepositoryQueryState";
import type { ResolvedRelationKeys } from "@voltis/modules/Database/Orm/Types/ResolvedRelationKeys";
import type { SelectQueryBuilder } from "@voltis/modules/Database/Query/Builders/SelectQueryBuilder";
import type { Expression } from "@voltis/modules/Database/Query/Expressions/Expression";
import type { ExistsExpression } from "@voltis/modules/Database/Query/Expressions/ExistsExpression";
import { NumericExpression } from "@voltis/modules/Database/Query/Expressions/NumericExpression";
import { and } from "@voltis/modules/Database/Query/Helpers/and";
import { count } from "@voltis/modules/Database/Query/Helpers/count";
import { exists } from "@voltis/modules/Database/Query/Helpers/exists";
import { notExists } from "@voltis/modules/Database/Query/Helpers/notExists";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * One relation of a filter's path, as its subquery reads it: the step,
 * its place in the path (0 for the relation nearest the row being
 * filtered), the columns it matches rows by, and the reference its
 * table is read under — the table itself, or an alias of it when the
 * table's own name would hide a table the subquery must still reach.
 */
type FilterLevel = {
    readonly step: HandleStep;
    readonly position: number;
    readonly keys: ResolvedRelationKeys;
    readonly source: AnyTable;
    readonly isRenamed: boolean;
};

/**
 * Builds the conditions a table repository filters its rows by
 * through a relation: `whereHas()` / `whereDoesntHave()`, and a
 * handle's `exists()` and `count()`. Each is a correlated subquery
 * over the relation's tables — no JOIN — built from the keys the
 * relation follows, with each relation's narrowing inside it.
 *
 * A handle's path is read from its last relation back to the row
 * being filtered: the outermost subquery reads the last relation's
 * table, and each relation before it is a nested `exists (...)`, down
 * to the innermost, which is correlated to the row being filtered. So
 * `count()` counts the rows the last relation reaches, each once —
 * `relations.comments.likes.count()` is the likes on a post's comments
 * — and `exists()` holds exactly when that count is above zero.
 *
 * Retired rows of a table with the `softDeletes` option are left out,
 * through every kind of relation, as the query builder's read filter
 * leaves them out inside each subquery, unless the handle asked for
 * them with `withTrashed()` — so a filter and a load of the same handle
 * agree on which rows exist. A pivot's retired rows link nothing.
 *
 * Every table the path reads must be on the connection of the table
 * being filtered, since the subqueries run inside its query: a
 * relation across connections can be loaded, but not filtered by.
 */
export class RelationFilter
{
    public static readonly displayName: string = "RelationFilter";

    /**
     * `exists (...)` over the handle's path, or `not exists (...)` when
     * `negated`: whether the row has at least one row the handle reaches.
     */
    public static exists(handle: AnyRelationHandle, call: RelationCall, negated: boolean): ExistsExpression<string>
    {
        const subquery = RelationFilter.subqueryOf(handle, call);

        return negated ? notExists(subquery) : exists(subquery);
    }

    /**
     * `(select count(*) ...)` over the handle's path: how many rows the
     * handle reaches, each once.
     */
    public static count(handle: AnyRelationHandle, call: RelationCall): NumericExpression<number, string, true>
    {
        const subquery = RelationFilter.subqueryOf(handle, call).select(count());

        // A count answers one row whatever it counts, so it is never null.
        return new NumericExpression<number, string, true>({
            node: { kind: "subquery", statement: subquery.toSelectNode() },
            referencedAliases: subquery.freeAliases,
            family: ColumnFamily.Numeric,
            decode: DeclaredDecode.Number,
            isNeverNull: true,
            defaultKey: null,
        });
    }

    /**
     * The outermost subquery of the handle's path: the handle's own
     * relation, with the relations before it nested inside, the
     * innermost correlated to the row being filtered.
     */
    private static subqueryOf(handle: AnyRelationHandle, call: RelationCall): SelectQueryBuilder<RepositoryQueryState>
    {
        const owner = handle.$set.$owner;

        RelationFilter.requireOneConnection(owner, [...handle.$parentSteps, handle.$step], call);

        const outermost = RelationFilter.levelOf(handle, handle.$step, handle.$parentSteps.length, null);
        const innerLevels = handle.$parentSteps.reduceRight<readonly FilterLevel[]>(
            (laterLevels, step, position) => [RelationFilter.levelOf(handle, step, position, laterLevels[0] ?? outermost), ...laterLevels],
            []
        );

        return RelationFilter.levelQuery(owner, outermost, innerLevels, null);
    }

    /**
     * One relation of the path as a filter level. Its table is read
     * under its own name, unless that name is the filtered table's or
     * the next level's — which its subquery reaches from inside and
     * would otherwise hide — when it is read under an alias instead.
     */
    private static levelOf(
        handle: AnyRelationHandle,
        step: HandleStep,
        position: number,
        nextLevel: FilterLevel | null
    ): FilterLevel
    {
        const target = step.node.relation.target;
        const isRenamed = target.$alias === handle.$set.$owner.$alias || target.$alias === nextLevel?.source.$alias;

        return {
            step: step,
            position: position,
            keys: step.node.keys(handle.$set.$repositoryName),
            source: isRenamed ? alias(target, `voltis_relation_${position + 1}`) : target,
            isRenamed: isRenamed,
        };
    }

    /**
     * A level's subquery: its relation's rows, narrowed, that link to the
     * level before it — or, for the innermost, to the row being
     * filtered — and to the row of the level after it, `outer`, whose
     * subquery holds this one.
     */
    private static levelQuery(
        owner: AnyTable,
        level: FilterLevel,
        innerLevels: readonly FilterLevel[],
        outer: FilterLevel | null
    ): SelectQueryBuilder<RepositoryQueryState>
    {
        let levelQuery = RelationFilter.selectFrom(owner, level.source);

        if (level.step.includesRetiredRows)
        {
            levelQuery = levelQuery.withTrashed();
        }

        levelQuery = RelationFilter.narrowed(owner, levelQuery, level);

        const innerLevel = innerLevels.at(-1);

        levelQuery = innerLevel === undefined
            ? levelQuery.where(RelationFilter.link(owner, level, owner))
            : levelQuery.where(exists(RelationFilter.levelQuery(owner, innerLevel, innerLevels.slice(0, -1), level)));

        if (outer !== null)
        {
            levelQuery = levelQuery.where(RelationFilter.link(owner, outer, level.source));
        }

        return levelQuery;
    }

    /**
     * The condition a level's rows meet: the row the relation hangs
     * from, read under `previous`, holds the key the level's row answers
     * to. A `belongsToMany()` row meets it when a pivot row links the
     * two — read under an alias when the pivot's own name would hide
     * either side — so a row two pivot rows link still counts once.
     */
    private static link(owner: AnyTable, level: FilterLevel, previous: AnyTable): Expression<boolean | null, string, boolean>
    {
        const keys = level.keys;
        const currentColumn = RelationFilter.columnOf(level.source, keys.targetColumn);
        const previousColumn = RelationFilter.columnOf(previous, keys.ownerColumn);

        if (keys.kind !== "belongs-to-many")
        {
            return currentColumn.eq(previousColumn);
        }

        const pivot = keys.pivot.$alias === previous.$alias || keys.pivot.$alias === level.source.$alias
            ? alias(keys.pivot, `voltis_relation_pivot_${level.position + 1}`)
            : keys.pivot;

        return exists(
            RelationFilter.selectFrom(owner, pivot)
                .where(RelationFilter.columnOf(pivot, keys.pivotTargetColumn).eq(currentColumn))
                .where(RelationFilter.columnOf(pivot, keys.pivotOwnerColumn).eq(previousColumn))
        );
    }

    /**
     * The level's query with its relation's narrowing. A narrowing names
     * the related table by its own name, so a level read under an alias
     * checks it in a subquery of its own, which reads the table under
     * its own name and matches the level's row by primary key.
     */
    private static narrowed(
        owner: AnyTable,
        levelQuery: SelectQueryBuilder<RepositoryQueryState>,
        level: FilterLevel
    ): SelectQueryBuilder<RepositoryQueryState>
    {
        const conditions = level.step.narrowing?.conditions ?? [];

        if (conditions.length === 0)
        {
            return levelQuery;
        }

        if (level.isRenamed === false)
        {
            return conditions.reduce((query, condition) => query.where<string>(condition), levelQuery);
        }

        const target = level.step.node.relation.target;

        // The level's own query already left out the retired rows it
        // should, so this one only judges the narrowing of a row it kept.
        const sameRow = RelationFilter.selectFrom(owner, target).withTrashed().where(and(
            ...target.$definition.primaryKey.map((keyPropertyName) =>
                RelationFilter.columnOf(target, keyPropertyName).eq(RelationFilter.columnOf(level.source, keyPropertyName))
            )
        ));

        return levelQuery.where(exists(conditions.reduce((query, condition) => query.where<string>(condition), sameRow)));
    }

    /**
     * Refuses a path that reads a table on another connection than the
     * filtered table's, naming the relation and both connections.
     */
    private static requireOneConnection(owner: AnyTable, steps: readonly HandleStep[], call: RelationCall): void
    {
        const ownerConnection = RelationFilter.connectionNameOf(owner);

        for (const step of steps)
        {
            const declaredKeys = step.node.relation.declaredKeys;
            const tables = declaredKeys.kind === "belongs-to-many"
                ? [step.node.relation.target, declaredKeys.pivot]
                : [step.node.relation.target];

            for (const table of tables)
            {
                const tableConnection = RelationFilter.connectionNameOf(table);

                if (tableConnection !== ownerConnection)
                {
                    throw new QueryBuildError(
                        `${call} filters by the relation '${step.node.path}' inside the query over ` +
                        `'${PersistedSubject.tableNameOf(owner.$definition)}', on connection '${ownerConnection}', and ` +
                        `its table '${PersistedSubject.tableNameOf(table.$definition)}' is on '${tableConnection}'. A ` +
                        `relation across connections can be loaded with with(), but not filtered by.`
                    );
                }
            }
        }
    }

    /**
     * A select over `table` to nest in the filter: it never runs on its
     * own, so the connection it is built on is the filtered table's,
     * whose query it runs in.
     */
    private static selectFrom(owner: AnyTable, table: AnyTable): SelectQueryBuilder<RepositoryQueryState>
    {
        return getGlobalDatabaseManager()
            .connection(owner.$definition.connection ?? undefined)
            .from(table) as unknown as SelectQueryBuilder<RepositoryQueryState>;
    }

    private static connectionNameOf(table: AnyTable): string
    {
        return table.$definition.connection ?? getGlobalDatabaseManager().defaultConnectionName();
    }

    private static columnOf(table: AnyTable, columnPropertyName: string): Expression<DatabaseValue, string, boolean>
    {
        // A table reference carries one column object per declared
        // property, and the resolved keys name declared properties.
        return Reflect.get(table, columnPropertyName) as Expression<DatabaseValue, string, boolean>;
    }
}
