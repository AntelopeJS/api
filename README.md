<a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration src="./.github/readme/strip.svg" width="100%" alt="PROVIDER · API: part of AntelopeJS, hexagonal architecture beyond your own code. A glowing button reads Star AntelopeJS."></a>

<div align="center">

# `@antelopejs/api`

<a href="https://www.npmjs.com/package/@antelopejs/api"><img data-illustration alt="npm" src="https://img.shields.io/npm/v/@antelopejs/api?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="./LICENSE"><img data-illustration alt="License" src="https://img.shields.io/npm/l/@antelopejs/api?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="https://discord.gg/g4pFt6eXqu"><img data-illustration alt="Discord" src="https://img.shields.io/badge/Discord-18181B?logo=discord&style=for-the-badge&color=000000"></a> <a href="https://interfaces.antelopejs.com/docs/api/introduction"><img data-illustration alt="Documentation" src="https://img.shields.io/badge/Docs-18181B?style=for-the-badge&color=000000"></a> <a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration alt="Star AntelopeJS" src="https://img.shields.io/github/stars/AntelopeJS/antelopejs?label=Star%20AntelopeJS&style=for-the-badge&labelColor=000000&color=000000&logo=github"></a>

**The HTTP and WebSocket server of AntelopeJS, built on the Node.js http, https and ws servers.**

[Documentation](https://interfaces.antelopejs.com/docs/api/introduction) · [Interfaces](#interfaces) · [All interfaces and providers](https://github.com/AntelopeJS/antelopejs#ecosystem)

</div>

The HTTP and WebSocket server module of AntelopeJS. It implements the API interfaces on the Node.js `http`, `https`, and `ws` servers, so the controllers and routes that other modules declare with `@antelopejs/interface-api` answer requests.

## Interfaces

| Interface                                                                            | Documentation                                                            |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| [`@antelopejs/interface-api`](https://github.com/AntelopeJS/interface-api)           | [API](https://interfaces.antelopejs.com/docs/api/introduction)           |
| [`@antelopejs/interface-api-util`](https://github.com/AntelopeJS/interface-api-util) | [API Util](https://interfaces.antelopejs.com/docs/api-util/introduction) |

The interface pages document controllers, routes, parameter injection, prefix and postfix handlers, and WebSocket handlers.

## Install

```bash
ajs project modules add @antelopejs/api
```

The command writes the module's default configuration, which is one HTTP server on `localhost:8080`. In a project whose modules import `@antelopejs/interface-api`, `ajs project modules install` also adds this module when nothing implements the interface yet.

## Configuration

```typescript [antelope.config.ts]
import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "my-project",
  modules: {
    api: {
      source: {
        type: "package",
        package: "@antelopejs/api",
        version: "~1.11.0",
      },
      config: {
        servers: [
          { protocol: "http", host: "localhost", port: 8080 },
          { protocol: "https", port: 8443, cert: "<pem>", key: "<pem>" },
        ],
        publicBaseUrl: "https://api.example.com",
        strictPort: false,
        autoListen: true,
        shutdownGracePeriodMs: 5000,
        compression: true,
        etag: true,
        cors: {
          allowedOrigins: ["https://app.example.com", /\.example\.com$/],
          allowedMethods: ["GET", "POST", "PUT", "DELETE"],
          allowedHeaders: ["content-type", "authorization"],
          credentials: true,
          maxAge: 600,
        },
      },
    },
  },
});
```

| Key                     | Default                      | Description                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `servers`               | one HTTP server on port `80` | Servers to start. Each entry takes `protocol` (`http` or `https`), an optional `host` and `port`, and any Node.js `http.ServerOptions` or `https.ServerOptions`.                                                                                                                                                                                                         |
| `publicBaseUrl`         | `API_LOCAL_BASE_URL` in dev  | Origin that browsers use to reach the API. Outside development it is required, and the boot fails without it.                                                                                                                                                                                                                                                            |
| `strictPort`            | `false`                      | In development, fail instead of falling back to the next free port. Outside development, the module always binds the exact port.                                                                                                                                                                                                                                         |
| `autoListen`            | `true`                       | Set to `false` to create the servers and serve them only when a module calls `Listen()`.                                                                                                                                                                                                                                                                                 |
| `shutdownGracePeriodMs` | `1000`, `5000` at shutdown   | How long a stop lets in-flight requests finish, in milliseconds. Event streams and websockets still open when it elapses are destroyed. Unset, the drain at project shutdown uses the 5 s the core waits for it before it stops the other modules, so an event stream or websocket left open holds the shutdown for those 5 s. The core caps the whole shutdown at 10 s. |
| `compression`           | `true`                       | Send JSON and script answers over 1 KB with gzip to the clients that accept it. Set to `false` when a proxy in front of the module already compresses. See [Compression](#compression).                                                                                                                                                                                  |
| `etag`                  | `true`                       | Give complete answers over 1 KB an `ETag`, so a browser that already holds the current body gets a `304` instead of it. Set to `false` to send every body in full. See [Revalidation](#revalidation).                                                                                                                                                                    |
| `cors`                  | none                         | CORS policy. `allowedMethods` defaults to `GET,HEAD,PUT,PATCH,POST,DELETE`, and `credentials` defaults to `true`. `maxAge` defaults to 600 seconds, so a browser that already asked may keep the old answer for up to 10 minutes after you tighten the policy; `maxAge: 5` restores the browsers' own default. Change the policy at run time with `SetCorsConfig()`.     |

An idle connection stays open for 65 s unless its `servers` entry sets `keepAliveTimeout`, in milliseconds. Keep this value above the idle timeout of the proxy in front of the module, so that the proxy never sends a request on a connection the module is closing. For example, set `620000` behind Google Cloud's load balancer, which keeps connections for 600 s. A lower value saves memory when Node.js serves TLS itself to many clients. A client that left a request half sent can hold a shutdown for the full grace period. This option is not `keepAlive`, which is TCP keep-alive.

In development, loopback origins (`localhost`, `127.0.0.1`, `[::1]`, any port) pass CORS without configuration. List every other origin in `allowedOrigins`.

A WebSocket upgrade follows the same policy: the module answers `403` to an `Origin` that `allowedOrigins` does not match. The server's own origin, which is the requested host or `publicBaseUrl`, always passes, and so does a request without an `Origin` header, such as one from a server or a command-line client. Without a `cors` configuration, no other origin passes. `allowedOrigins` compares a string exactly, so `"*"` matches no origin. To accept origins by pattern, use a RegExp.

### Compression

The module compresses an answer with gzip when all of these are true:

- Its content type is JSON (`application/json`, `application/*+json`) or JavaScript.
- Its body is over 1,024 bytes and complete. A script or JSON text that the handler writes to `getWriteStream()` and ends before it returns counts as complete.
- The request's `Accept-Encoding` header accepts gzip.

The compressed answer carries `Content-Encoding: gzip` and its own `Content-Length`. A strong `ETag` becomes weak (`W/"..."`), because its bytes differ from the plain answer, so compare `If-None-Match` without the `W/` prefix. Both the compressed and the plain answer carry `Vary: Accept-Encoding`.

The module sends these answers without compressing them: a stream still open when the handler returns, server-sent events, a `206`, a `500`, and an answer that already has a `Content-Encoding`. To keep one route uncompressed, set `Content-Encoding: identity` on its answer.

### Revalidation

A browser that reads the same URL again asks whether the copy it holds is still current. The module answers `304` without a body when it is, so an unchanged list costs one round trip instead of a download. Scripts on the page still receive a `200` with the whole body, which the browser takes from its cache.

The module adds a weak `ETag`, computed from the body, when all of these are true:

- The request is a `GET` or a `HEAD`, and its answer is a `200`.
- The body is over 1,024 bytes and is not a stream.
- The answer has no `ETag` of its own and no `Cache-Control: no-store`.

The handler, the middlewares and the monitors run for every request and see the `200`. To keep one route out, set `Cache-Control: no-store` on its answer. A route that sets its own `ETag` compares `If-None-Match` itself.

A proxy between the browser and the module must forward the `If-None-Match` header. Without that header, every answer is sent in full.

### Config variables

The module publishes three [config variables](https://framework.antelopejs.com/docs/concepts/configuration#module-config-variables). Each one comes from the first entry of `servers`. Other modules read them with `${@api.<NAME>}`, where `api` is the module's key in `modules`.

| Variable              | Value                                                      |
| --------------------- | ---------------------------------------------------------- |
| `API_PORT`            | The port that the first server bound.                      |
| `API_LOCAL_BASE_URL`  | The same-host origin, for example `http://127.0.0.1:8080`. |
| `API_PUBLIC_BASE_URL` | `publicBaseUrl`, without trailing slashes.                 |

```typescript fragment [antelope.config.ts]
modules: {
  "file-storage-local": {
    config: { baseUrl: "${@api.API_PUBLIC_BASE_URL}" },
  },
},
```

The module binds its listening sockets before any other module constructs, so `API_PORT` is always the port the server serves.

The package names the function that computes them, `configVars` in `dist/config-vars.js`, in `antelopeJs.configVarsFile`. A tool that reads the project without running it, such as `ajs dms build`, resolves `${@api.<NAME>}` with that function. In that case `API_PORT` is the configured port, and `API_PUBLIC_BASE_URL` falls back to `API_LOCAL_BASE_URL` when `publicBaseUrl` is not set.

### Startup gate

The module serves the port from `construct` on. Until the core announces that every module has started, it answers every request with `503`, the body `error.server_starting`, and `Retry-After: 1`. `@antelopejs/core` sends that announcement as `Events.ModulesStarted` of `@antelopejs/interface-core/modules`. When the whole project starts to stop at shutdown (`Events.ModulesStopping`), the module answers `503` again to a new request on a connection already open, and refuses new connections. It then drains: the requests in flight finish before any module stops, so a handler can still call the modules it needs. The core waits at most 5 s for the drain, then stops the modules anyway. Stopping, reloading, or removing a single module at run time leaves the gate open.

A module that fails to start at launch ends the project. The module answers `503` until the start fails, then the core destroys every module, `ajs project` exits with code 1, and the port refuses connections. A `start()` that has not settled after 120 seconds makes the start fail the same way. A module marked `optional: true` in the project config starts after the gate opens, and the project runs on without it when its start fails. Nothing runs for a request the gate holds, so a client can retry it. The module answers CORS preflights while the gate is closed, so a browser can read the `503`.

`GET /_live` answers `200` whenever the port accepts connections. Use it as the liveness probe, and use a normal route as the readiness probe.

### Request diagnostics channel

The module publishes each HTTP request on `antelopejs.http.request`, a [`TracingChannel`](https://nodejs.org/api/diagnostics_channel.html#class-tracingchannel) of `node:diagnostics_channel`. A tracing or metrics tool subscribes to it to learn which route answers. The channel needs no configuration. To send the requests to an OpenTelemetry collector, follow [Tracing](https://framework.antelopejs.com/docs/guides/tracing).

```typescript
import { tracingChannel } from "node:diagnostics_channel";

interface HttpRequest {
  method: string;
  route?: {
    location: string;
    controller: string;
    handler: string;
    module?: string;
  };
  error?: unknown;
}

const requests = tracingChannel<HttpRequest, HttpRequest>(
  "antelopejs.http.request",
);

requests.subscribe({
  start({ method, route }) {
    console.log(method, route?.location ?? "no route");
  },
  end() {},
  asyncStart() {},
  asyncEnd() {},
  error({ route, error }) {
    console.error(route?.location ?? "no route", error);
  },
});
```

Every event of a request carries the same message:

| Field              | Value                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------- |
| `method`           | The method the client sent. It is `HEAD` for a `HEAD` request that a `GET` route answers. |
| `route`            | The route that answers, or `undefined` when none matches, as for a CORS preflight.        |
| `route.location`   | Where the route is registered, such as `/orders/:id`.                                     |
| `route.controller` | The class name of the controller.                                                         |
| `route.handler`    | The name of the handler method.                                                           |
| `route.module`     | The ID of the module that registered the route, or `undefined` when it is unknown.        |
| `error`            | What the route threw. Only the `error` event and the events after it carry it.            |

`start` comes before the first prefix handler, and `asyncEnd` after the last postfix handler. Monitors run and the answer goes out after `asyncEnd`, so the time between the two events is not the response time.

The channel publishes `error` when a prefix handler, the route's handler or a postfix handler throws. An `HTTPResult` thrown on purpose, such as a `403`, counts too, so check the value before you report a failure. An `HTTPResult` that a handler returns is not an error, whatever its status.

The channel does not publish WebSocket connections, or requests that the [startup gate](#startup-gate) answers, `GET /_live` included.

## Quick start

In the module that serves the routes, add the interface.

```bash
pnpm add @antelopejs/interface-api
```

Declare a controller in the module entry. Its decorators register the routes when the module loads.

```typescript [src/index.ts]
import { Controller, Get, Parameter } from "@antelopejs/interface-api";

export class HelloController extends Controller("/greetings") {
  @Get()
  hello(@Parameter("name", "query") name: string | true | undefined) {
    return { message: `Hello ${typeof name === "string" ? name : "world"}` };
  }
}

export function construct(): void {}
export function destroy(): void {}
export function start(): void {}
export function stop(): void {}
```

`@Get()` without a location uses the method name, so the route is `/greetings/hello`. Run the project with `ajs project dev`, then call `GET http://localhost:8080/greetings/hello?name=Ada`.

## OpenAPI document

`antelope-openapi` writes the OpenAPI 3.1 document of a module, which a client generator such as `@hey-api/openapi-ts` can read. It runs at build time, on the TypeScript source and the built files, and starts no server.

In the module that declares the routes, add this package as a development dependency:

```bash
pnpm add -D @antelopejs/api
```

Set `sourceMap: true` in the module's `tsconfig.json`, build the module, then run the command in its directory:

```bash
pnpm exec antelope-openapi
```

| Option       | Default                  | Description                           |
| ------------ | ------------------------ | ------------------------------------- |
| `--module`   | the current directory    | The module to describe.               |
| `--entry`    | `main` in `package.json` | The built file that declares routes.  |
| `--tsconfig` | `tsconfig.json`          | The TypeScript project of the module. |
| `--out`      | `openapi.json`           | The document to write.                |

The command loads the entry, so the entry must declare its routes when it loads, and any other code at its top level runs too. The module needs `typescript` and `@antelopejs/interface-api` 0.4.2 or later. With an older interface, the command stops with an error.

The document describes, for each route:

- The path, query and header parameters, those that a guard or the handler reads from the request included.
- The body, from its declared type, from the validator it goes through, or from the checks the code makes on its fields.
- The answers, from what the handler returns and from each `HTTPResult` that its code, its guards and its prefix and postfix handlers can throw or return.
- The credential, when the code reads the `Authorization` header.

### Limits of the document

The `x-undescribed` list of the document names what it leaves out of a route, and why:

- WebSocket routes, routes with a `::` catch-all segment, and routes registered for any method.
- A parameter that the code reads by a computed name, and a request that the code hands to a function the command cannot follow.
- A body or an answer whose type is `unknown`.

The list does not name these limits:

- An error that another module throws is missing, such as a `403` from the provider of an interface function that a guard calls.
- An error that is not an `HTTPResult` is missing. The server answers it with `500`.
- A field that the code reads from an `unknown` body is always optional, even when the code refuses a body without it.
- A field declared `unknown` accepts any value, in a body as in an answer. So does the repeated part of a union that contains itself, such as a type for any JSON value.
- An answer can be one that the route never gives, because the command keeps both sides of a condition it cannot decide.

## Documentation

- [API](https://interfaces.antelopejs.com/docs/api/introduction) documents the `@antelopejs/interface-api` contract that this module implements.
- [API Util](https://interfaces.antelopejs.com/docs/api-util/introduction) documents the `@antelopejs/interface-api-util` contract that this module implements.
- [Configuration](https://framework.antelopejs.com/docs/concepts/configuration) documents module sources, `config` blocks, and config variables in `antelope.config.ts`.

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                          | Supported | Tested with |
| -------------------------------- | --------- | ----------- |
| `@antelopejs/core`               | `~1.27.0` | `1.27.2`    |
| `@antelopejs/interface-api`      | `~0.5.0`  | `0.5.0`     |
| `@antelopejs/interface-api-util` | `~0.5.1`  | `0.5.1`     |
| `@antelopejs/interface-core`     | `~0.5.1`  | `0.5.8`     |

<!-- antelopejs-docs-compat:end -->

The generated table lists `@antelopejs/core`, which this module requires as a peer dependency, and the interface packages it loads, with their ranges read from `package.json`. If another loaded module declares a range that excludes the copy this module loads, `@antelopejs/core` refuses to start the project. It reports `Incompatible interface package resolution` and names the module, its range, and the copy it found.

## Contributing

```bash
pnpm install
pnpm dev            # run the playground/ project in watch mode
pnpm lint
pnpm format:check
pnpm knip
pnpm test           # build, then ajs module test
```

Read the [contribution guidelines](CONTRIBUTING.md) before opening a pull request.

## Part of AntelopeJS

This package belongs to [AntelopeJS](https://github.com/AntelopeJS/antelopejs), the TypeScript framework where modules depend on contracts and the application chooses the provider. The open-source back office [AntelopeJS DMS](https://github.com/AntelopeJS/dms) is built on it.

<!-- antelopejs-framework-modules:start -->

| Area         | Contracts                                                                                                                                                                                                                                                                                                                                                                                                                  | Providers                                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | [`interface-api`](https://github.com/AntelopeJS/interface-api) · [`interface-api-util`](https://github.com/AntelopeJS/interface-api-util) · [`interface-data-api`](https://github.com/AntelopeJS/interface-data-api)                                                                                                                                                                                                       | **`api`**                                                                                                                                                                                                                                           |
| Auth         | [`interface-auth`](https://github.com/AntelopeJS/interface-auth)                                                                                                                                                                                                                                                                                                                                                           | [`auth-jwt`](https://github.com/AntelopeJS/auth-jwt)                                                                                                                                                                                                |
| Database     | [`interface-database`](https://github.com/AntelopeJS/interface-database) · [`interface-database-decorators`](https://github.com/AntelopeJS/interface-database-decorators) · [`interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) · [`interface-mongodb`](https://github.com/AntelopeJS/interface-mongodb) · [`interface-rethinkdb`](https://github.com/AntelopeJS/interface-rethinkdb) | [`postgres`](https://github.com/AntelopeJS/postgres) · [`mysql`](https://github.com/AntelopeJS/mysql) · [`mongodb`](https://github.com/AntelopeJS/mongodb) · [`rethinkdb`](https://github.com/AntelopeJS/rethinkdb)                                 |
| Event store  | [`interface-event-store`](https://github.com/AntelopeJS/interface-event-store)                                                                                                                                                                                                                                                                                                                                             | [`event-store-database`](https://github.com/AntelopeJS/event-store-database) · [`clickhouse`](https://github.com/AntelopeJS/clickhouse)                                                                                                             |
| Redis        | [`interface-redis`](https://github.com/AntelopeJS/interface-redis) · [`interface-redis-scheduler`](https://github.com/AntelopeJS/interface-redis-scheduler)                                                                                                                                                                                                                                                                | [`redis`](https://github.com/AntelopeJS/redis)                                                                                                                                                                                                      |
| Email        | [`interface-email`](https://github.com/AntelopeJS/interface-email)                                                                                                                                                                                                                                                                                                                                                         | [`nodemailer`](https://github.com/AntelopeJS/nodemailer) · [`brevo`](https://github.com/AntelopeJS/brevo)                                                                                                                                           |
| File storage | [`interface-file-storage`](https://github.com/AntelopeJS/interface-file-storage)                                                                                                                                                                                                                                                                                                                                           | [`file-storage-local`](https://github.com/AntelopeJS/file-storage-local) · [`file-storage-s3`](https://github.com/AntelopeJS/file-storage-s3)                                                                                                       |
| Payments     | [`interface-payment`](https://github.com/AntelopeJS/interface-payment) · [`interface-subscriptions`](https://github.com/AntelopeJS/interface-subscriptions) · [`interface-stripe`](https://github.com/AntelopeJS/interface-stripe)                                                                                                                                                                                         | [`stripe`](https://github.com/AntelopeJS/stripe) · [`mollie`](https://github.com/AntelopeJS/mollie) · [`checkout-com`](https://github.com/AntelopeJS/checkout-com) · [`payment-subscriptions`](https://github.com/AntelopeJS/payment-subscriptions) |

<!-- antelopejs-framework-modules:end -->

## License

[Apache-2.0](LICENSE)

## Requirements

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->
