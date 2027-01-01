---
name: formal-route-tree
description: Generated-input check that the route table of @antelopejs/api registers, matches and unregisters like a Map-based reference router for any set of routes whose segments, parameter names and methods come from arbitrary strings, Object.prototype keys included (constructor, __proto__, toString, valueOf, hasOwnProperty), in the five handler modes. Use when a change touches src/route-table.ts, src/route-level.ts or src/route-search.ts, adds a lookup table, a parameter store or an index to the route tree, or needs proof that no path segment, method or parameter name can break registration or matching.
---

# Formal check: the route tree against a reference router

The module keeps routes in a tree of `RouteLevel`s, one tree per handler mode and method. A segment, a method or a parameter name is a string a developer or a content editor picks, such as a dms category slug `/constructor`. A lookup table that inherits from `Object.prototype` answers those names with an inherited function: registration threw `TypeError` and a request to `/valueOf/x` never got an answer (#135, #104).

**The property.** For any generated set of up to 10 routes, in any of the five modes (`handler`, `websocket`, `prefix`, `postfix`, `monitor`), whose segments are literals, `:name` parameters and a trailing `::name` catch-all, with literals, names and methods drawn from `Object.prototype` keys and from arbitrary Unicode strings, then for every probe request, before and after any subset of the routes is unregistered and after all are, the route table answers what `ReferenceRouter` in `src/test/route-reference.ts` answers: the same handler with the same parameters for `handler` and `websocket`, the same list in the same order for `prefix`, `postfix` and `monitor`, and `hasHandlers` agrees at every step. The reference keeps each table in a `Map`, so no name can collide with a prototype key; it states the documented rules: a method is lower-cased and `*`, empty or absent means `any`, a literal beats a parameter and a parameter beats a catch-all, and the first handler registered at a location answers.

**The harm.** A route that cannot be registered fails the module that declares it, and a path that throws inside the listener leaves the client waiting for an answer that never comes.

## Run it

From the repository root, with port 5010 free:

```sh
pnpm test                                                                            # 200 scenarios
pnpm run build && FORMAL_RUNS=2000 npx ajs module test . -f dist/test/formal-route-tree.test.js   # 2000 scenarios
```

`FORMAL_RUNS` and `FORMAL_SEED` override the bounds and the seed. `pnpm test` runs `src/test/formal-route-tree.test.ts` with `ajs module test`, so `pnpm run checks` and the CI test job cover it.

| Bounds | Scenarios | Wall time |
| --- | --- | --- |
| `pnpm test` and the default | 200 | 0.1 s |
| `FORMAL_RUNS=2000` | 2000 | 1 s |

The seed is fixed (`20261117`), so a run repeats. Another seed explores other scenarios: `FORMAL_SEED=7 FORMAL_RUNS=2000`.

Each scenario runs on a private copy of `src/route-table.ts` that the test loads again, because the shared table holds the CORS handlers of the module under test. The `pure-rand/types/*` path in `tsconfig.json` and the `pure-rand` devDependency exist for fast-check's types: `module: commonjs` does not read the package's `exports`. fast-check 5 is ESM only and needs another `module` setting.

## Findings

None open. `unregisterHandler` removes the nodes it leaves empty, so two sibling dynamic segments (`:a` and `:b`) or two catch-alls that match the same path are tried in the order of the routes registered now. The property never registers a route after it unregisters one, so it does not reach that order: `src/test/routing-parameters.test.ts` does.

## Scope and assumptions

| Covers | What it holds to |
| --- | --- |
| `src/route-table.ts` | registration, the exact-path index, lookups and removal |
| `src/route-level.ts`, `src/route-search.ts` | the tree and its walk, parameter capture and restore on backtracking |

Sync commit: `bd8056e`. Move it forward only after you confirm the check still describes the covered code at the new commit.

- A segment is a whole `:name` or a whole `::name`; a patterned segment such as `item-:id.json` and a catch-all with a suffix are not generated.
- A literal is generated without `/`, `%`, `:` or a line terminator, because `.` of a dynamic segment does not match a line terminator and no URL path holds one. It then takes the canonical spelling `canonicalSegment` of `src/request-path.ts` gives, which the table matches on; `src/test/encoded-path.test.ts` covers the other spellings.
- A route is registered once under its id, with the default priority; priority order is not generated.
- The check calls the route table, not the HTTP listener: how `server.ts` splits the URL, lower-cases the method and falls back from `HEAD` to `GET` is for the other suites in `src/test`.

## Confirm the check can fail

| Scratch change | Result |
| --- | --- |
| `git show 6c58d92^:src/route-table.ts` (and `route-level.ts`, `route-search.ts`) copied over the three files, the code before #135 | Fails on the first scenario: a `handler` route `/constructor` throws `Cannot read properties of undefined (reading 'push')` |
| In `restoreParameter` of `src/route-search.ts`, assign `previousValue` where it deletes the parameter | A `postfix` lookup collects a handler with `toLocaleString: null` that the reference does not give |

Drop each change with `git checkout src` and confirm the check is back to exit 0.
