# Changelog

## v1.11.1

[compare changes](https://github.com/AntelopeJS/api/compare/v1.11.0...v1.11.1)

### 🩹 Fixes

- Accept TypeScript 6 as the peer of the OpenAPI command ([#249](https://github.com/AntelopeJS/api/pull/249))

### ❤️ Contributors

- Antony Rizzitelli

## v1.11.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.10.0...v1.11.0)

### ⚠️ Upgrade notes

- An idle connection now stays open for 65 s, where Node.js closed it after about 6 s. Keep `keepAliveTimeout` of the `servers` entry above the idle timeout of the proxy or load balancer in front. 65 s covers nginx and AWS load balancers, which keep connections for 60 s, but not Google Cloud's load balancer (600 s: set `620000`), Caddy (120 s) or Traefik (90 s). When Node.js serves TLS itself to many clients, a lower value saves memory, and `keepAliveTimeout: 5000` restores the old behaviour.
- Without `cors.maxAge`, a preflight answer now lets browsers keep it for 10 minutes instead of 5 s. After you tighten the CORS policy, a browser may follow the old one for up to 10 minutes. Set `maxAge: 5` to keep the old behaviour.
- A complete `200` over 1 KB to a `GET` or a `HEAD` now carries a weak `ETag`, and a request that sends it back in `If-None-Match` gets a `304` without a body. A proxy in front of the module must forward `If-None-Match`, and a client that sends that header itself must accept a `304`. Set `etag: false` to turn it off, or `Cache-Control: no-store` on the answer of a route to keep it out.

### 🚀 Enhancements

- **openapi:** Write the OpenAPI document of a module at build time ([#231](https://github.com/AntelopeJS/api/pull/231))
- **server:** Publish each HTTP request on a diagnostics channel ([#230](https://github.com/AntelopeJS/api/pull/230))
- **server:** Answer 304 when the client holds the current body ([#239](https://github.com/AntelopeJS/api/pull/239))

### 🔥 Performance

- **server:** Send small writes at once on accepted connections ([#233](https://github.com/AntelopeJS/api/pull/233))
- **server:** End silent connections at once on shutdown ([#234](https://github.com/AntelopeJS/api/pull/234))
- **routing:** Remove a route without walking the route tree ([#232](https://github.com/AntelopeJS/api/pull/232))
- **server:** Keep idle connections open for 65 s ([#246](https://github.com/AntelopeJS/api/pull/246))
- **cors:** Let browsers cache a preflight for 10 minutes ([#247](https://github.com/AntelopeJS/api/pull/247))
- **server:** Queue every connection of a burst the system allows ([#243](https://github.com/AntelopeJS/api/pull/243))

### 🩹 Fixes

- **server:** Decode path parameters before a route reads them ([#229](https://github.com/AntelopeJS/api/pull/229))
- **server:** Correct port binding, cut streams and route removal ([#236](https://github.com/AntelopeJS/api/pull/236))
- **openapi:** Describe routes as the server runs them ([#237](https://github.com/AntelopeJS/api/pull/237))
- **server:** Answer the next request after a refused upload ([#238](https://github.com/AntelopeJS/api/pull/238))
- **server:** Let a client that just connected send its first request ([#240](https://github.com/AntelopeJS/api/pull/240))
- **server:** Correct connection, origin and header handling, and move to interface-api 0.5 ([#248](https://github.com/AntelopeJS/api/pull/248))
- **server:** Answer while the thread pool is held by slow work ([#242](https://github.com/AntelopeJS/api/pull/242))
- **server:** Destroy a stream body when its client leaves ([#235](https://github.com/AntelopeJS/api/pull/235))

### 📖 Documentation

- **changelog:** Add the upgrade notes of 1.10.0 ([#227](https://github.com/AntelopeJS/api/pull/227))

### 📦 Build

- Leave the compiled tests out of the published package ([#245](https://github.com/AntelopeJS/api/pull/245))

### 🏡 Chore

- **deps:** Update non-major dependencies ([#241](https://github.com/AntelopeJS/api/pull/241))

### ✅ Tests

- Hold the clock in slow tests and remove duplicate ones ([#244](https://github.com/AntelopeJS/api/pull/244))

### ❤️ Contributors

- Antony Rizzitelli

## v1.10.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.9.0...v1.10.0)

### ⚠️ Upgrade notes

- api 1.10 needs `@antelopejs/core` ~1.27 and `@antelopejs/interface-api` ~0.4.1.
- A WebSocket upgrade now follows the CORS origins, as an HTTP request does: an `Origin` that `cors.allowedOrigins` does not match gets `403`. List the origin of every page that opens a WebSocket. A page on the API's own origin needs no entry, and neither does a client that sends no `Origin`. Desktop and mobile shells count when they send an origin such as `capacitor://localhost` or `null`.
- If a proxy rewrites the `Host` header, set `publicBaseUrl` to the origin browsers use.

### 🚀 Enhancements

- **server:** Apply the CORS origins to WebSocket upgrades ([#226](https://github.com/AntelopeJS/api/pull/226))
- **server:** Name the matched route on the request context ([#221](https://github.com/AntelopeJS/api/pull/221))

### 🩹 Fixes

- **server:** End a request the server cannot answer as asked ([#225](https://github.com/AntelopeJS/api/pull/225))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#224](https://github.com/AntelopeJS/api/pull/224))

### ❤️ Contributors

- Antony Rizzitelli

## v1.9.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.8.1...v1.9.0)

### 🚀 Enhancements

- **server:** Send JSON and script answers over 1 KB with gzip ([#219](https://github.com/AntelopeJS/api/pull/219))

### 🏡 Chore

- **deps:** Update pnpm to v10.34.10 ([#216](https://github.com/AntelopeJS/api/pull/216))
- **deps:** Update non-major dependencies ([#217](https://github.com/AntelopeJS/api/pull/217))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.12 ([#218](https://github.com/AntelopeJS/api/pull/218))
- **deps:** Update antelopejs packages ([#220](https://github.com/AntelopeJS/api/pull/220))

### ❤️ Contributors

- Antony Rizzitelli

## v1.8.1

[compare changes](https://github.com/AntelopeJS/api/compare/v1.8.0...v1.8.1)

### 🏡 Chore

- **changelog:** Dms, dms-frontend and api ready to release together… ([#211](https://github.com/AntelopeJS/api/pull/211))
- **deps:** Update dependency @types/node to ^24.19.5 ([#213](https://github.com/AntelopeJS/api/pull/213))
- **deps:** Update dependency @antelopejs/core to v1.26.1 ([#212](https://github.com/AntelopeJS/api/pull/212))
- **deps:** Update @antelopejs/tooling-configs to ~0.11.10 ([#215](https://github.com/AntelopeJS/api/pull/215))
- **deps:** Update dependency @antelopejs/interface-core to v0.5.5 ([#214](https://github.com/AntelopeJS/api/pull/214))

### ❤️ Contributors

- Antony Rizzitelli

## v1.8.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.13...v1.8.0)

### 🩹 Fixes

- **deps:** Update dependency @antelopejs/core to ~1.26.0 ([#204](https://github.com/AntelopeJS/api/pull/204))
- **deps:** Dms, dms-frontend and api ready to release together on… ([#209](https://github.com/AntelopeJS/api/pull/209))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to v1.25.5 ([#202](https://github.com/AntelopeJS/api/pull/202))
- **deps:** Dms, dms-frontend and api ready to release together on… ([#207](https://github.com/AntelopeJS/api/pull/207))

### Upgrade notes

- Modules served by api 1.8 must use `@antelopejs/interface-api` 0.4 and `@antelopejs/core` ~1.26. `@antelopejs/interface-api` 0.4 requires a location on `Prefix`, `Postfix` and `Monitor` ([interface-api#166](https://github.com/AntelopeJS/interface-api/pull/166)), so pass one to each.

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.13

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.12...v1.7.13)

### 🚀 Enhancements

- Promote work/2026-12-06-fix-the-bugs-and-gaps-found-in-the-2026-93556d1c to main ([#201](https://github.com/AntelopeJS/api/pull/201))

### 🩹 Fixes

- **deps:** Depend on the stable @antelopejs/interface-api

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to v1.25.3 ([#197](https://github.com/AntelopeJS/api/pull/197))
- **deps:** Update antelopejs tooling configs ([#198](https://github.com/AntelopeJS/api/pull/198))
- **deps:** Update non-major dependencies ([#200](https://github.com/AntelopeJS/api/pull/200))

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.12

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.11...v1.7.12)

### 🩹 Fixes

- **route-search:** Read parameters only from own keys ([#194](https://github.com/AntelopeJS/api/pull/194))
- **lint:** Satisfy antelopejs(no-inherited-key-lookup) ([#196](https://github.com/AntelopeJS/api/pull/196))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to v1.25.2 ([#195](https://github.com/AntelopeJS/api/pull/195))

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.11

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.10...v1.7.11)

### 🩹 Fixes

- **deps:** Peer @antelopejs/core ~1.25.0 and declare mocha ([#192](https://github.com/AntelopeJS/api/pull/192))

### 📦 Build

- **ci:** Sync tooling-configs 0.10.12 ([#184](https://github.com/AntelopeJS/api/pull/184))
- **deps:** Sync tooling-configs 0.10.14 ([#187](https://github.com/AntelopeJS/api/pull/187))
- **deps:** Sync tooling-configs 0.10.15 ([#188](https://github.com/AntelopeJS/api/pull/188))

### 🏡 Chore

- **deps:** Declare one @types/node major across the workspace ([#183](https://github.com/AntelopeJS/api/pull/183))
- **deps:** Update dependency @antelopejs/core to v1.24.9 ([#185](https://github.com/AntelopeJS/api/pull/185))
- **deps:** Update dependency @antelopejs/core to v1.24.12 ([#189](https://github.com/AntelopeJS/api/pull/189))
- **deps:** Update dependency @types/node to ^24.19.4 ([#190](https://github.com/AntelopeJS/api/pull/190))
- **deps:** Update non-major dependencies ([#191](https://github.com/AntelopeJS/api/pull/191))

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.10

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.9...v1.7.10)

### 🩹 Fixes

- **playground:** Pin interface-api to the stable range ([#175](https://github.com/AntelopeJS/api/pull/175))

### 🏡 Chore

- **deps:** Update dependency oxlint-tsgolint to v7.0.2008 ([#176](https://github.com/AntelopeJS/api/pull/176))
- **deps:** Update dependency rimraf to v6.1.4 ([#177](https://github.com/AntelopeJS/api/pull/177))
- **deps:** Update antelopejs tooling configs ([#179](https://github.com/AntelopeJS/api/pull/179))
- **deps:** Update dependency eslint-plugin-perfectionist to v5.14.0 ([#182](https://github.com/AntelopeJS/api/pull/182))
- **deps:** Update dependency @antelopejs/core to v1.24.8 ([#174](https://github.com/AntelopeJS/api/pull/174))

### ✅ Tests

- Stop the Stress-failing tests from racing the clock ([#178](https://github.com/AntelopeJS/api/pull/178))

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.9

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.8...v1.7.9)

### 🩹 Fixes

- **server:** Recognise an HTTPResult from another interface-api copy ([#172](https://github.com/AntelopeJS/api/pull/172))
- **deps:** Depend on the stable @antelopejs/interface-api

### 📖 Documentation

- Promote next to main ([#166](https://github.com/AntelopeJS/api/pull/166))

### ✅ Tests

- Size the formal route tree timeout for a loaded host ([#168](https://github.com/AntelopeJS/api/pull/168))

### 🤖 CI

- Roll out the trunk CI ([#167](https://github.com/AntelopeJS/api/pull/167))
- Re-sync the AntelopeJS pack for the release app ([#169](https://github.com/AntelopeJS/api/pull/169))
- Stop forwarding the retired RELEASE_GITHUB_TOKEN ([#171](https://github.com/AntelopeJS/api/pull/171))

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.8

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.7...v1.7.8)

### 🩹 Fixes

- **shutdown:** Let the drain wait for requests in flight up to the core's 5 s ([#162](https://github.com/AntelopeJS/api/pull/162))
- Require core 1.24.4 for the shutdown drain ([#163](https://github.com/AntelopeJS/api/pull/163))

### Upgrade notes

- Drain at shutdown needs `@antelopejs/core` 1.24.4 or later. From `Events.ModulesStopping` the module refuses new connections and waits for the requests in flight before any module stops. On an earlier core the port stays open until this module stops, and the gate answers `503` there.

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.7

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.6...v1.7.7)

### 🚀 Enhancements

- **shutdown:** Drain requests in flight before any module stops ([#160](https://github.com/AntelopeJS/api/pull/160))

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.6

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.5...v1.7.6)

### 🩹 Fixes

- **shutdown:** Let in-flight requests finish within a configurable grace period ([#156](https://github.com/AntelopeJS/api/pull/156))

### 📦 Build

- Move to @antelopejs/tooling-configs 0.8 and the three-tier CI ([#154](https://github.com/AntelopeJS/api/pull/154))

### ✅ Tests

- Add a formal target for the route tree and journeys for refused upgrades and oversized bodies ([#157](https://github.com/AntelopeJS/api/pull/157))
- **verify:** Cover shutdownGracePeriodMs and read the quick start from README.md ([#158](https://github.com/AntelopeJS/api/pull/158))

### ❤️ Contributors

- Antony Rizzitelli

## v1.7.5

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.4...v1.7.5)

### 🩹 Fixes

- **deps:** Accept @antelopejs/core 1.24 ([#153](https://github.com/AntelopeJS/api/pull/153))

### ✅ Tests

- Build test thenables with a plain then and drop their ts-expect-error ([#150](https://github.com/AntelopeJS/api/pull/150))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.4

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.3...v1.7.4)

### 💅 Refactors

- **thenable:** Drop the last lint suppression and lower its ceiling to 0 ([#148](https://github.com/AntelopeJS/api/pull/148))

### 📖 Documentation

- **readme:** Adopt the AntelopeJS framework README style ([#147](https://github.com/AntelopeJS/api/pull/147))

### 📦 Build

- **deps:** Cap @antelopejs ranges below the next minor with tooling-configs 0.6.0 ([#152](https://github.com/AntelopeJS/api/pull/152))

### ✅ Tests

- Move off-contract input tests to untyped JS specs ([#149](https://github.com/AntelopeJS/api/pull/149))

### 🤖 CI

- Run CI on Windows in parallel with Linux ([#151](https://github.com/AntelopeJS/api/pull/151))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.3

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.2...v1.7.3)

### 🩹 Fixes

- **routes:** Handle a started parameter's rejection when a later one throws synchronously ([#146](https://github.com/AntelopeJS/api/pull/146))

### 📖 Documentation

- **verify:** Add the features index the verify-module skill points to ([#144](https://github.com/AntelopeJS/api/pull/144))

### 📦 Build

- **deps:** Bump @antelopejs/tooling-configs to 0.5.0 ([#143](https://github.com/AntelopeJS/api/pull/143))
- **deps:** Bump @antelopejs/tooling-configs to 0.5.1 ([#145](https://github.com/AntelopeJS/api/pull/145))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.2

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.1...v1.7.2)

### 🔥 Performance

- **verify:** Compile each controllers source once per journey run ([#132](https://github.com/AntelopeJS/api/pull/132))

### 🩹 Fixes

- **verify:** List the files each feature's journeys catch breaks in ([#133](https://github.com/AntelopeJS/api/pull/133))
- **routing:** Route path segments named like Object.prototype keys ([#135](https://github.com/AntelopeJS/api/pull/135))
- **server:** Answer a handler's returned 0, false or null as JSON ([#138](https://github.com/AntelopeJS/api/pull/138))
- **config-vars:** Publish the default server when servers is absent ([#139](https://github.com/AntelopeJS/api/pull/139))
- **cors:** Match a g or y RegExp origin on every request ([#140](https://github.com/AntelopeJS/api/pull/140))
- **server:** Send a refused WebSocket upgrade's answer to the client ([#136](https://github.com/AntelopeJS/api/pull/136))
- **routes:** Run prefixes, postfixes and monitors declared for the method "*" ([#137](https://github.com/AntelopeJS/api/pull/137))

### 📖 Documentation

- **readme:** Say a module that fails to start ends the project ([#134](https://github.com/AntelopeJS/api/pull/134))

### 📦 Build

- **deps:** Bump @antelopejs/tooling-configs to 0.4.0 ([#142](https://github.com/AntelopeJS/api/pull/142))

### ✅ Tests

- **server:** Pin that postfix handlers skip a throwing main handler ([#141](https://github.com/AntelopeJS/api/pull/141))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.1

[compare changes](https://github.com/AntelopeJS/api/compare/v1.7.0...v1.7.1)

### 🩹 Fixes

- Release the servers and listening sockets in destroy ([#126](https://github.com/AntelopeJS/api/pull/126))
- **deps:** Update ws to resolve runtime advisories ([#129](https://github.com/AntelopeJS/api/pull/129))

### 📦 Build

- **deps:** Bump @antelopejs packages to the 2026-11-06 releases ([#131](https://github.com/AntelopeJS/api/pull/131))

### 🏡 Chore

- **verify:** Remove seeded runs from the verification skill ([#127](https://github.com/AntelopeJS/api/pull/127))
- **ci:** Remove the weekly mutation caller ([#128](https://github.com/AntelopeJS/api/pull/128))

### 🤖 CI

- Call ci-node.yml@v1 ([#130](https://github.com/AntelopeJS/api/pull/130))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.7.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.6.0...v1.7.0)

### 💅 Refactors

- Clear the residual ratchet findings ([#81](https://github.com/AntelopeJS/api/pull/81))

### 📖 Documentation

- **readme:** Use one Discord invite ([#94](https://github.com/AntelopeJS/api/pull/94))
- **github:** Send questions and ideas to Discord ([#105](https://github.com/AntelopeJS/api/pull/105))
- **readme:** Link the package to AntelopeJS and AntelopeJS DMS ([f71e813](https://github.com/AntelopeJS/api/commit/f71e813))

### 📦 Build

- **deps:** Bump @antelopejs/tooling-configs to 0.2.17 ([#83](https://github.com/AntelopeJS/api/pull/83))

### 🏡 Chore

- Land the cleanup campaign on main ([#124](https://github.com/AntelopeJS/api/pull/124))
- **release:** V2.0.0 ([9afcf22](https://github.com/AntelopeJS/api/commit/9afcf22))
- **release:** Return the manifest to 1.6.0 before the 1.x release ([#125](https://github.com/AntelopeJS/api/pull/125))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v1.6.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.5.0...v1.6.0)

### 🚀 Enhancements

- Require interface-api 0.1 and interface-api-util 0.2 ([#80](https://github.com/AntelopeJS/api/pull/80))

### 💅 Refactors

- Clean the repo with the guardrail pack ([#77](https://github.com/AntelopeJS/api/pull/77))

### 📖 Documentation

- **changelog:** Upgrade notes of api 1.5.0 ([#74](https://github.com/AntelopeJS/api/pull/74))

### 📦 Build

- **deps:** Adopt @antelopejs/interface-api 0.1.0 ([#78](https://github.com/AntelopeJS/api/pull/78))
- **deps:** Adopt @antelopejs/interface-api-util 0.2.0 ([#79](https://github.com/AntelopeJS/api/pull/79))

### 🏡 Chore

- Adopt the guardrail pack from tooling-configs 0.2.0 ([#75](https://github.com/AntelopeJS/api/pull/75))
- Configure Renovate with the shared preset ([#76](https://github.com/AntelopeJS/api/pull/76))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.5.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.4.0...v1.5.0)

### Upgrade notes

- `package.json` declares `antelopeJs.configVarsFile: "dist/config-vars.js"`, which exports `configVars(config)`, the pure function computing `API_PORT`, `API_LOCAL_BASE_URL` and `API_PUBLIC_BASE_URL` ([#72](https://github.com/AntelopeJS/api/pull/72)). Tools that read the project without starting it (`ajs dms build`, `ajs dms start`, dms-frontend 0.9) resolve `${@api.*}` from it. Without `publicBaseUrl`, `configVars` falls back to `API_LOCAL_BASE_URL`; `provide()` still refuses a missing `publicBaseUrl` outside development.
- With `@antelopejs/core` 1.17.1, the startup gate closes only when the whole project stops: stopping, reloading or uninstalling one module no longer makes the api answer `503` ([#73](https://github.com/AntelopeJS/api/pull/73)). Core 1.17.0 still closes it on a single-module stop.

### 🚀 Enhancements

- **config-vars:** Declare configVars as antelopeJs.configVarsFile ([#72](https://github.com/AntelopeJS/api/pull/72))

### 📖 Documentation

- **changelog:** Upgrade notes for 1.4.0 ([#71](https://github.com/AntelopeJS/api/pull/71))
- **readme:** The startup gate closes only when the whole project stops ([#73](https://github.com/AntelopeJS/api/pull/73))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.4.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.5...v1.4.0)

### ⚠️ Upgrade notes

- **api 1.4.0 requires `@antelopejs/core` 1.17.0** (and `@antelopejs/interface-core` >=0.2.6): the startup gate opens on `Events.ModulesStarted`, which only core 1.17.0 emits. With an older core, every request stays answered `503 error.server_starting`.
- A module that fails to start leaves the project answering `503`.
- A module whose `start()` has not settled after 120 s fails the start, so the project keeps answering `503`.

### 🚀 Enhancements

- **server:** Answer 503 until every module has started ([#67](https://github.com/AntelopeJS/api/pull/67))
- **startup-gate:** Follow core lifecycle through interface-core events ([#70](https://github.com/AntelopeJS/api/pull/70))

### 📦 Build

- Compile with the package's own type packages only ([#68](https://github.com/AntelopeJS/api/pull/68))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.5

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.4...v1.3.5)

### 📖 Documentation

- Rewrite the README ([#64](https://github.com/AntelopeJS/api/pull/64))
- **agents:** Simplify repository guidance ([#65](https://github.com/AntelopeJS/api/pull/65))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.4

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.3...v1.3.4)

### 🩹 Fixes

- **api:** Answer 400 when a request parameter fails to parse ([#62](https://github.com/AntelopeJS/api/pull/62))

### 📖 Documentation

- **readme:** Fix the outdated CLI commands in the README ([#60](https://github.com/AntelopeJS/api/pull/60))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.3

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.2...v1.3.3)

### 🩹 Fixes

- **shutdown:** End open connections within a grace period on stop ([#58](https://github.com/AntelopeJS/api/pull/58))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.2

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.1...v1.3.2)

### 🩹 Fixes

- **port-binding:** Warn when the server falls back to another port ([#57](https://github.com/AntelopeJS/api/pull/57))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.1

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.0...v1.3.1)

### 🩹 Fixes

- **port-reservation:** Serve the port bound during provide instead of re-listening ([#55](https://github.com/AntelopeJS/api/pull/55))

### 📖 Documentation

- Summarise the 1.3.0 prerelease line in the stable entry ([#49](https://github.com/AntelopeJS/api/pull/49))
- **readme:** Remove social card image ([#50](https://github.com/AntelopeJS/api/pull/50))

### 🏡 Chore

- Remove .git-blame-ignore-revs ([#51](https://github.com/AntelopeJS/api/pull/51))
- **playground:** Update antelope dependencies to latest ([#54](https://github.com/AntelopeJS/api/pull/54))

### 🤖 CI

- **release:** Release next from a dedicated branch and restore requireCommits ([#52](https://github.com/AntelopeJS/api/pull/52))
- **release:** Reference the shared release workflows through v1 ([#53](https://github.com/AntelopeJS/api/pull/53))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.0-next.2...v1.3.0)

This release promotes the `1.3.0-next` line to stable. It carries everything published from `v1.3.0-next.0` to `v1.3.0-next.2`, summarised here and listed version by version in the sections below.

### 🚀 Enhancements

- Publish api port and base urls as config variables: `API_PORT`, `API_LOCAL_BASE_URL` and `API_PUBLIC_BASE_URL` are published for other modules to reference, the port is reserved before it is published so the advertised value is the one actually bound, and `publicBaseUrl` becomes required outside development instead of silently minting loopback links ([#44](https://github.com/AntelopeJS/api/pull/44))

### 🩹 Fixes

- Publish config variables from the provide callback, the phase the core runs before any module constructs, carrying the port reservation with them ([#45](https://github.com/AntelopeJS/api/pull/45))
- Advertise the server under a single loopback spelling: the dev registry named it `localhost` while the published variables derived `127.0.0.1`, two origins as far as a browser is concerned ([#46](https://github.com/AntelopeJS/api/pull/46))

### 🏡 Chore

- Align community files with the organization defaults ([#43](https://github.com/AntelopeJS/api/pull/43))
- **release:** Allow a release with no commits since the last tag ([#47](https://github.com/AntelopeJS/api/pull/47))
- Install stable @antelopejs/core in CI ([#48](https://github.com/AntelopeJS/api/pull/48))

### 🤖 CI

- Use shared npm release workflow ([#42](https://github.com/AntelopeJS/api/pull/42))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.0-next.2

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.0-next.1...v1.3.0-next.2)

### 🩹 Fixes

- Advertise the server under a single loopback spelling ([#46](https://github.com/AntelopeJS/api/pull/46))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.0-next.1

[compare changes](https://github.com/AntelopeJS/api/compare/v1.3.0-next.0...v1.3.0-next.1)

### 🩹 Fixes

- Publish config variables from the provide callback ([#45](https://github.com/AntelopeJS/api/pull/45))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.3.0-next.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.2.5...v1.3.0-next.0)

### 🚀 Enhancements

- Publish api port and base urls as config variables ([#44](https://github.com/AntelopeJS/api/pull/44))

### 🏡 Chore

- Align community files with the organization defaults ([#43](https://github.com/AntelopeJS/api/pull/43))

### 🤖 CI

- Use shared npm release workflow ([#42](https://github.com/AntelopeJS/api/pull/42))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>

## v1.2.5

[compare changes](https://github.com/AntelopeJS/api/compare/v1.2.4...v1.2.5)

### 🩹 Fixes

- **api:** Enforce late controller guards ([#41](https://github.com/AntelopeJS/api/pull/41))

### 🏡 Chore

- Replace Biome with oxlint, oxfmt and Knip ([#39](https://github.com/AntelopeJS/api/pull/39))

### 🤖 CI

- Standardize npm releases ([#38](https://github.com/AntelopeJS/api/pull/38))

### ❤️ Contributors

- Antony Rizzitelli <rizzitelli.antony@pm.me>
- Thomas ([@Thomasims](http://github.com/Thomasims))

## v1.2.4

[compare changes](https://github.com/AntelopeJS/api/compare/v1.2.3...v1.2.4)

### 🔥 Performance

- Optimize HTTP routing hot paths ([#37](https://github.com/AntelopeJS/api/pull/37))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.2.3

[compare changes](https://github.com/AntelopeJS/api/compare/v1.2.2...v1.2.3)

### 🩹 Fixes

- Support interface-core 0.0.11 ([#36](https://github.com/AntelopeJS/api/pull/36))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.2.2

[compare changes](https://github.com/AntelopeJS/api/compare/v1.2.1...v1.2.2)

### 🔥 Performance

- **api:** Compile controller resolution plans ([#29](https://github.com/AntelopeJS/api/pull/29))
- **server:** Skip empty middleware work ([#30](https://github.com/AntelopeJS/api/pull/30))
- **router:** Index exact static handlers ([#31](https://github.com/AntelopeJS/api/pull/31))
- **router:** Compile dynamic parameter extraction ([#32](https://github.com/AntelopeJS/api/pull/32))
- **server:** Add synchronous HTTP request path ([#33](https://github.com/AntelopeJS/api/pull/33))
- **http:** Reuse response results through request lifecycle ([#35](https://github.com/AntelopeJS/api/pull/35))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.2.1

[compare changes](https://github.com/AntelopeJS/api/compare/v1.2.0...v1.2.1)

### 📖 Documentation

- **readme:** Document dev loopback origin reflection in CORS section ([#27](https://github.com/AntelopeJS/api/pull/27))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.2.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.1.3...v1.2.0)

### 🚀 Enhancements

- **cors:** Reflect loopback origins in development mode ([#26](https://github.com/AntelopeJS/api/pull/26))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.1.3

[compare changes](https://github.com/AntelopeJS/api/compare/v1.1.2...v1.1.3)

## v1.1.2

[compare changes](https://github.com/AntelopeJS/api/compare/v1.1.1...v1.1.2)

## v1.1.1

[compare changes](https://github.com/AntelopeJS/api/compare/v1.1.0...v1.1.1)

### 🩹 Fixes

- **server:** Coerce configured port to a number before fallback ([#23](https://github.com/AntelopeJS/api/pull/23))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.1.0

[compare changes](https://github.com/AntelopeJS/api/compare/v1.0.0...v1.1.0)

### 🚀 Enhancements

- **server:** Fall back to free ports in dev and expose listening endpoints ([#21](https://github.com/AntelopeJS/api/pull/21))
- **cors:** Make credentials, max-age and allowed headers configurable ([#22](https://github.com/AntelopeJS/api/pull/22))

### 🏡 Chore

- Update package.json ([ca657fa](https://github.com/AntelopeJS/api/commit/ca657fa))
- Update dependencies ([8a5ffb9](https://github.com/AntelopeJS/api/commit/8a5ffb9))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>

## v1.0.0

[compare changes](https://github.com/AntelopeJS/api/compare/v0.2.0...v1.0.0)

### 🚀 Enhancements

- **api:** Add PartialController helper ([#17](https://github.com/AntelopeJS/api/pull/17))
- **api:** Add catch-all route parameter support ([#16](https://github.com/AntelopeJS/api/pull/16))
- **api:** Add manual listen control for server startup ([#18](https://github.com/AntelopeJS/api/pull/18))
- **api:** Add @Monitor decorator for always-run observers ([#19](https://github.com/AntelopeJS/api/pull/19))

### 🩹 Fixes

- Handle empty body in JSONBody decorator ([ab6eee8](https://github.com/AntelopeJS/api/commit/ab6eee8))

### 📦 Build

- Upgrade api-util to beta version ([bfc9577](https://github.com/AntelopeJS/api/commit/bfc9577))
- Replace rm -rf with rimraf ([#13](https://github.com/AntelopeJS/api/pull/13))

### 🏡 Chore

- Remove unused script ([80db286](https://github.com/AntelopeJS/api/commit/80db286))
- Replicate ai agent config files (.agents/.claude) ([#14](https://github.com/AntelopeJS/api/pull/14))
- Simplify CI workflow triggers and update AGENTS.md ([0f1137b](https://github.com/AntelopeJS/api/commit/0f1137b))
- Migrate from eslint and prettier to biome ([#20](https://github.com/AntelopeJS/api/pull/20))
- Migrate from local beta interfaces to published @antelopejs packages ([55a3d1e](https://github.com/AntelopeJS/api/commit/55a3d1e))
- Bump release-it to 19.2.4 ([12c85ce](https://github.com/AntelopeJS/api/commit/12c85ce))

### 🎨 Styles

- Format destroy function ([feec286](https://github.com/AntelopeJS/api/commit/feec286))

### 🤖 CI

- Remove test:coverage step from CI workflow ([3803084](https://github.com/AntelopeJS/api/commit/3803084))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>
- MrSociety404 <fabrice@altab.be>
- Glastis ([@Glastis](http://github.com/Glastis))

## v0.2.0

[compare changes](https://github.com/AntelopeJS/api/compare/v0.1.0...v0.2.0)

### 🚀 Enhancements

- Changelog generation is now using changelogen ([#9](https://github.com/AntelopeJS/api/pull/9))
- Api-util@dev interface ([#11](https://github.com/AntelopeJS/api/pull/11))

### 📖 Documentation

- Improved shields ([#7](https://github.com/AntelopeJS/api/pull/7))

### 📦 Build

- Update prepare command ([9e0cd3f](https://github.com/AntelopeJS/api/commit/9e0cd3f))
- Command 'build' that remove previous one before building ([#8](https://github.com/AntelopeJS/api/pull/8))
- Update changelog config ([57dc4f2](https://github.com/AntelopeJS/api/commit/57dc4f2))
- Update lock file ([97b7c9a](https://github.com/AntelopeJS/api/commit/97b7c9a))
- Add release-it-changelogen dep ([006b77a](https://github.com/AntelopeJS/api/commit/006b77a))

### 🏡 Chore

- Add example for assertValidation ([7d1248b](https://github.com/AntelopeJS/api/commit/7d1248b))
- Update tsconfig.json paths ([455636c](https://github.com/AntelopeJS/api/commit/455636c))

### 🤖 CI

- Validate export generation ([#10](https://github.com/AntelopeJS/api/pull/10))

### ❤️ Contributors

- Antony Rizzitelli <upd4ting@gmail.com>
- Thomas ([@Thomasims](http://github.com/Thomasims))
- Thomasims <thomas@antelopejs.com>
- Fabrice Cst <fabrice@altab.be>
- Glastis ([@Glastis](http://github.com/Glastis))

## [0.1.0](https://github.com/AntelopeJS/api/compare/v0.0.1...v0.1.0) (2025-05-29)

### Features

- add JSONBody parameter provider and assert utility function ([#3](https://github.com/AntelopeJS/api/issues/3)) ([2349558](https://github.com/AntelopeJS/api/commit/23495586ff3618795ce7585a601d0dac5bed5d92))
- default config ([#6](https://github.com/AntelopeJS/api/issues/6)) ([cc00ddc](https://github.com/AntelopeJS/api/commit/cc00ddc8aaee3ba0ad196682a2a3bdd219182b7c))

### Bug Fixes

- default config ([900ea22](https://github.com/AntelopeJS/api/commit/900ea2202589c54ea63a0c3f52e9df40ec217388))
- use correct path mappings for playground interfaces ([#2](https://github.com/AntelopeJS/api/issues/2)) ([3ed7582](https://github.com/AntelopeJS/api/commit/3ed7582d65112adc20ef24cdcdb01a10a9192177))

## 0.0.1 (2025-05-08)
