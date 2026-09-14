import type { QuerySource, QueryState } from "@voltis/modules/Database/Query/Builders/Types/QueryState";
import type { RefsOf, SelectionOf } from "@voltis/modules/Database/Query/Builders/Types/SelectionOf";
import type { SourceLike } from "@voltis/modules/Database/Query/Builders/Types/SourceLike";

/** The aliases the query's sources provide. */
export type SourceAliases<Sources extends readonly QuerySource[]> = Sources[number]["alias"];

/** The free set after an expression referencing `Refs` joins the query: whatever no source provides. */
export type Free<State extends QueryState, Refs extends string> =
    State["free"] | Exclude<Refs, SourceAliases<State["sources"]>>;

/** The state `from(source)` starts: one non-nullable source, nothing selected, the source's own free references. */
export type FromState<Source extends SourceLike, ExtraFree extends string = never> = {
    readonly sources: readonly [{
        readonly alias: Source["$alias"];
        readonly row: Source["$row"];
        readonly families: Source["$families"];
        readonly nullable: false;
    }];
    readonly selection: null;
    readonly free: Source["$free"] | ExtraFree;
};

type JoinedSources<Sources extends readonly QuerySource[], Source extends SourceLike, Nullable extends boolean> = readonly [
    ...Sources,
    {
        readonly alias: Source["$alias"];
        readonly row: Source["$row"];
        readonly families: Source["$families"];
        readonly nullable: Nullable;
    },
];

type MarkAllNullable<Sources extends readonly QuerySource[]> = {
    readonly [Index in keyof Sources]: {
        readonly alias: Sources[Index]["alias"];
        readonly row: Sources[Index]["row"];
        readonly families: Sources[Index]["families"];
        readonly nullable: true;
    };
};

/** The free set after a join: the condition's references minus every source, plus what the joined source leaves free. */
type FreeAfterJoin<State extends QueryState, Source extends SourceLike, Refs extends string> =
    State["free"] | Exclude<Refs, SourceAliases<State["sources"]> | Source["$alias"]> | Source["$free"];

/** An inner, left or cross join: the joined source is appended, nullable for a left join. */
export type AfterJoin<State extends QueryState, Source extends SourceLike, Nullable extends boolean, Refs extends string> = {
    readonly sources: JoinedSources<State["sources"], Source, Nullable>;
    readonly selection: State["selection"];
    readonly free: FreeAfterJoin<State, Source, Refs>;
};

/** A lateral join: the subquery's own free references may name the sources before it, so those resolve here. */
export type AfterLateralJoin<State extends QueryState, Source extends SourceLike, Nullable extends boolean, Refs extends string> = {
    readonly sources: JoinedSources<State["sources"], Source, Nullable>;
    readonly selection: State["selection"];
    readonly free: State["free"] | Exclude<Refs | Source["$free"], SourceAliases<State["sources"]> | Source["$alias"]>;
};

/** A right join makes every source before it nullable. */
export type AfterRightJoin<State extends QueryState, Source extends SourceLike, Refs extends string> = {
    readonly sources: JoinedSources<MarkAllNullable<State["sources"]>, Source, false>;
    readonly selection: State["selection"];
    readonly free: FreeAfterJoin<State, Source, Refs>;
};

/** A full join makes every source nullable. */
export type AfterFullJoin<State extends QueryState, Source extends SourceLike, Refs extends string> = {
    readonly sources: JoinedSources<MarkAllNullable<State["sources"]>, Source, true>;
    readonly selection: State["selection"];
    readonly free: FreeAfterJoin<State, Source, Refs>;
};

/** Any clause that only references expressions — `where`, `having`, `groupBy`, `orderBy`, `distinctOn`, `window`: the free set grows, nothing else moves. */
export type AfterWhere<State extends QueryState, Refs extends string> = {
    readonly sources: State["sources"];
    readonly selection: State["selection"];
    readonly free: Free<State, Refs>;
};

/** `select(...items)`: the selection is replaced. */
export type AfterSelect<State extends QueryState, Items extends readonly unknown[]> = {
    readonly sources: State["sources"];
    readonly selection: SelectionOf<State["sources"], Items>;
    readonly free: Free<State, RefsOf<Items[number]>>;
};

/** `addSelect(...items)`: the selection grows — from nothing, it is the items alone. */
export type AfterAddSelect<State extends QueryState, Items extends readonly unknown[]> = {
    readonly sources: State["sources"];
    readonly selection: State["selection"] extends null
        ? SelectionOf<State["sources"], Items>
        : NonNullable<State["selection"]> & SelectionOf<State["sources"], Items>;
    readonly free: Free<State, RefsOf<Items[number]>>;
};

/** A set operation keeps the left side's shape; both sides' free references stay free. */
export type AfterSetOperation<State extends QueryState, Other extends QueryState> = {
    readonly sources: State["sources"];
    readonly selection: State["selection"];
    readonly free: State["free"] | Other["free"];
};
