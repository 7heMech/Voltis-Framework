// Three exports shaped like a table reference, none built by this
// copy of the framework. Only `impostor` carries the whole duck-typed
// shape — a string `$name`, an object `$definition`, an array
// `$columns` — and is reported as a foreign copy. `hollow` has a null
// definition and `notQuite` a non-array column list, so neither is a
// table reference at all, and both are ignored.
export const impostor = { $name: "impostors", $definition: {}, $columns: [] };

export const hollow = { $name: "hollow", $definition: null, $columns: [] };

export const notQuite = { $name: "x", $definition: {}, $columns: {} };
