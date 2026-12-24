# Playground

A local AntelopeJS project for trying `@antelopejs/api` while you change it. `antelope.config.ts` loads two modules from this repository: `api` from the parent folder, with one HTTP server on port `5010`, and `playground` from this folder.

## Run it

From the repository root, run the project in watch mode:

```bash
pnpm dev
```

`pnpm dev` runs `ajs project run -w -p playground`. Port `5010` must be free, because the test suites use it too.

## Routes

`PlaygroundController` in `src/index.ts` serves these routes under `/playground`:

| Route                       | Answer                                                                         |
| --------------------------- | ------------------------------------------------------------------------------ |
| `GET /playground/hello`     | `{ "message": "Hello World" }`                                                 |
| `POST /playground/echo`     | The JSON body under `received`.                                                |
| `PUT /playground/update`    | The JSON body under `updated`.                                                 |
| `DELETE /playground/remove` | `{ "message": "Deleted" }`                                                     |
| `GET /playground/ping`      | `{ "message": "Pong", "pong": "pong" }` for `?pong=pong`, and `400` otherwise. |

The `playground` module receives the three config variables of `api` (`API_PORT`, `API_LOCAL_BASE_URL`, and `API_PUBLIC_BASE_URL`) as `apiPort`, `apiLocalBaseUrl`, and `apiPublicBaseUrl`, and logs them from `construct`.

`LibraryController` in `src/library.ts` serves `/library`, with one route for each thing that the OpenAPI document describes or leaves out.

## Generate a TypeScript client

From the repository root, run the demo:

```bash
pnpm openapi
```

`openapi/demo.mts` starts the project when nothing answers on port `5010`, then does these steps:

1. Fetch `GET /openapi.json` and validate it.
2. Fill the body and answer schemas from the TypeScript source of the routes, with `openapi/types.mts`.
3. Validate the document again.
4. Generate a client with `@hey-api/openapi-ts`, and type-check `openapi/calls.ts.template` against it.
5. Call the running server with the client, and compare each answer with the expected one.

The document and the client are in `playground/dist/openapi`.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                          | Supported                                          | Tested with                                        |
| -------------------------------- | -------------------------------------------------- | -------------------------------------------------- |
| `@antelopejs/interface-api`      | `https://pkg.pr.new/@antelopejs/interface-api@180` | `https://pkg.pr.new/@antelopejs/interface-api@180` |
| `@antelopejs/interface-api-util` | `~0.4.0`                                           | `0.4.0`                                            |
| `@antelopejs/interface-core`     | `~0.5.1`                                           | `0.5.5`                                            |

<!-- antelopejs-docs-compat:end -->

## Requirements

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->
