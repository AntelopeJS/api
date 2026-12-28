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

`openapi/demo.mts` does these steps:

1. Build the module and the playground, and write the OpenAPI document with `antelope-openapi`. No server runs.
2. Validate the document.
3. Generate a client with `@hey-api/openapi-ts`, and type-check `openapi/calls.ts.template` against it.
4. Start the project when nothing answers on port `5010`, call it with the client, and compare each answer with the expected one.

The document and the client are in `playground/dist/openapi`.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                          | Supported | Tested with |
| -------------------------------- | --------- | ----------- |
| `@antelopejs/interface-api`      | `~0.5.0`  | `0.5.0`     |
| `@antelopejs/interface-api-util` | `~0.5.1`  | `0.5.1`     |
| `@antelopejs/interface-core`     | `~0.5.1`  | `0.5.7`     |

<!-- antelopejs-docs-compat:end -->

## Requirements

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->
