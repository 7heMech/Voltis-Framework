import type { ChunkBoundary } from "#voltis/modules/Database/Types/ChunkBoundary";
import type { QueryState } from "#voltis/modules/Database/Query/Builders/Types/QueryState";

/** A column of the query's first source — the table a keyset walk keys on. */
export type ColumnOfFirstSource<State extends QueryState> = {
    readonly $table: State["sources"][0]["alias"];
    readonly $column: string;
};

/** What `chunk()` takes beside its size. */
export type ChunkOptions<State extends QueryState> = {
    /**
     * `ChunkBoundary.Fixed` reads the largest key before the first
     * batch and walks only the rows that existed then, so the walk
     * terminates even when the consumer inserts into the same table.
     * Omitted ≡ `ChunkBoundary.Open`: rows appearing beyond the cursor
     * are picked up as the walk goes.
     */
    readonly boundary?: ChunkBoundary;

    /**
     * Walk an explicit key tuple instead of the primary key. The tuple
     * must END in the primary key — the builder cannot verify the
     * uniqueness of arbitrary columns, and a non-unique key skips rows
     * silently.
     */
    readonly by?: readonly ColumnOfFirstSource<State>[];
};
