/**
 * Whether two types are the same type, exactly. Mutual assignability is
 * not enough — `any` and `unknown` accept each other yet are not the
 * same type — so the check compares how each conditions a probe type,
 * which only identical types do alike.
 */
export type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;

/** Compiles only when `Condition` is `true`: wrap an `Equal<…>` in it to pin a type. */
export type Expect<Condition extends true> = Condition;
