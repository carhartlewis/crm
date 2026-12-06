# 0062: Effect all the way down in the API, in kebab-case domain folders

**Status:** accepted (2026-12). Builds on [0004](0004-effect-api-contract-not-trpc.md) (the
`HttpApi` contract) and [0001](0001-bun-toolchain-and-same-origin-api.md) (Bun is the test
runner).

## Context

`apps/api` uses Effect v4 (`effect@4.1.6`) at its edges, and the edges are correct: 56
`Context.Service` services, typed service interfaces, `Schema.TaggedError` contract errors in
`@comp/core/api`, `Config` for settings and `Schema.decode` for input. Inside, the code is mostly
Promise code in an Effect wrapper, and it does not follow the guidance in
`node_modules/effect/AGENTS.md` and the `effect` skill (`.agents/skills/effect`). An audit
found:

- **Promise core.** 1,374 `async` functions and 2,504 `await`s, but 177 `Effect.gen`. Store
  ports return Promises. Six files have their own `run` helper that changes every store failure
  into a defect (`tryPromise` then `orDie`). That code cannot be interrupted, traced, retried or
  given a timeout.
- **Effects run without the app's context.** 36 `Effect.runPromise`, `runPromiseExit` and
  `runFork` calls in the application, for example in `http/routes.ts`, `http/workflow-routes.ts`,
  `services/mail-send.ts` and `services/Memory.ts`. Each one starts from an empty context, so it
  loses the app's logger, tracer, references and interruption. 12 of them only write a log.
- **Background work with no owner.** 23 `void promise()` calls, for example
  `void backfillCompanyLogos(...)` in `Companies.layer`. Shutdown does not stop them and their
  failures are lost.
- **Errors outside the error channel.** 24 service classes `extend Error` (`OktaUnavailable`,
  `ScansPaused`, `GoogleSignedOut` …) and 130 `throw new` statements.
- **No spans.** 88 service methods are `(args) => Effect.gen(...)`, which Effect's `AGENTS.md`
  says to avoid. There are 48 `Effect.fn` calls and no spans.
- **Wall-clock time.** 153 `Date.now()` and `new Date()` calls and no `Clock` or `DateTime`, so
  tests inject `now` by hand and `TestClock` cannot help.
- **Layer wiring.** Service layers provide shared services (for example `Companies.layer`
  provides `Database`, `Memory`, `Images`, `Postgres` and `Hub`), and `main.ts` provides them
  again. Layer names differ: 51 `.layer`, 3 `.live`, and the constants `ConnectionsLive` and
  `AuthenticationLive`.
- **Structure.** 160 files sit at the top of `services/`. Some domains have folders (`hub/`,
  `scans/`, `pentests/`); others use name prefixes (21 `workflow-*.ts`, 10 `mail-*.ts`).
  `Connections.ts` sits next to `connections/`, and `Compliance.ts` next to `compliance/`.
  Store files use three name patterns (`connections/store-pg.ts`, `hub/hub-store-pg.ts`,
  `workflow-store-pg.ts`). The largest files have 1,300 to 2,400 lines.
- **File case.** `apps/api` has 38 PascalCase files. No other package in the monorepo has one.
  PascalCase does not mark the services either: `MailSender`, `VendorDocuments` and
  `BrowserSignins` live in kebab-case files. Effect does not require either case. Its own
  modules are PascalCase, and the `effect` skill's module example is kebab-case.

## Decision

### Files and folders

- **All files are kebab-case.** `companies.ts` exports `class Companies`. A file is named after
  its main export. Rename case-only changes in two `git mv` steps, because macOS file names
  ignore case.
- **One folder per domain.** `apps/api/src` has this shape:

  ```
  main.ts            builds the app layer and runs it
  config.ts
  platform/          postgres.ts, database.ts, kv.ts, images.ts, electric.ts, bullmq.ts, runtime.ts
  integrations/      github/, okta/, google-workspace/, google-calendar/, slack/, aws/
  domains/
    companies/
      companies.ts           the service: Context.Service, interface, layer
      companies-rules.ts     pure rules, no Effect services
      companies-store.ts     the store port (a Context.Service)
      companies-store-pg.ts  the Postgres adapter
      companies-store-memory.ts
      errors.ts              this domain's Schema.TaggedErrors
      companies.test.ts
      companies.integration.test.ts
  http/
    companies-routes.ts      one file per domain or contract group
  ```

  A domain folder holds one service and the files only it uses. Sub-areas of a big domain get
  sub-folders (`workflows/engine/`, `hub/listeners/`), not name prefixes. Store files are
  always `<domain>-store.ts`, `<domain>-store-pg.ts` and `<domain>-store-memory.ts`.
- **No source file is larger than 350 lines.** Today the median `apps/api` file has 167 lines
  and three in four have fewer than 280, so 350 is the normal size, not a target. Split by
  sub-area, not by kind of code. The same applies to `packages/core/src/api/index.ts`: one
  contract file per group, and `index.ts` joins them. Test files have no limit: they grow with
  cases, and a split would put one behavior's tests in two places.

### Services and layers

- Every service is a `Context.Service` with an `"@comp/api/<domain>/<Service>"` key and a
  `static readonly layer`. No other layer names, and no `*Live` constants. In-memory test
  doubles live in `*-memory.ts` files, and tests provide them with `Layer.succeed`.
- Every public service method is `Effect.fn("Service.method")`. Internal helpers on hot paths
  may use `Effect.fnUntraced`. A function that only returns `Effect.gen(...)` is not allowed.
- A service layer requires its dependencies and does not provide them, so a test can give it a
  memory store. `main.ts` provides every layer once, in named sub-graphs in dependency order:
  shared services (`Postgres`, `Database`, `Kv`, `Images`, `Hub`, `Memory` …) and each domain's
  store adapter (`TrackingStore.layer`).
- Store ports are `Context.Service`s whose methods return `Effect`, with a typed `StoreError`
  (`cause: Schema.Defect()`). Transactions take an Effect:
  `transact(f: (tx) => Effect<A, E, R>) => Effect<A, E | StoreError, R>`. The port's
  `static readonly layer` builds its Postgres adapter.
- Only adapter files call Promise APIs: `*-pg.ts` (Postgres and Prisma), `*-bullmq.ts` (queues)
  and `*-adapter.ts` (other libraries and workspace packages), plus `platform/` and
  `integrations/`. An adapter turns each call into one named effect with `storeCall` from
  `platform/failures.ts` or `Effect.tryPromise`. Other domain code has no `async`, no `await` and
  no `Promise` type.
- Workspace packages (`@comp/workflows`, `@comp/memory`, `@comp/integrations`, `@comp/mail`)
  keep their Promise APIs. The API wraps each call at an adapter, in one named effect.
- Tests build the service from its layer (`Tracking.layer` with
  `Layer.succeed(TrackingStore, memoryTrackingStore(seed).store)`), not from a second
  `makeTracking(store)` path. Tests stay on `bun:test` (ADR 0001) and run effects with
  `Effect.runPromise`, or with a `ManagedRuntime` when state or a `TestClock` must last across
  calls. `domains/tracking/` is the reference for this shape.

### Errors

- Every expected failure is a `Schema.TaggedError` returned in the error channel. No service
  class `extends Error`, and no `throw` in Effect code. Errors that cross HTTP stay in
  `@comp/core/api`; errors that stay in the API go in the domain's `errors.ts`.
- Each Promise call is wrapped by what its rejection means:

  | The Promise …                                  | Use                                                                         |
  | ---------------------------------------------- | --------------------------------------------------------------------------- |
  | cannot reject                                  | `Effect.promise`                                                            |
  | can reject, and a caller can answer truthfully | `Effect.tryPromise` with a `Schema.TaggedError` in `catch`                  |
  | can reject, but only a bug or outage causes it | `Effect.tryPromise` into the adapter's `StoreError` or `*Unavailable` error |

- A `StoreError` or `*Unavailable` error becomes a defect (a logged 500) at the service method,
  with `dieOnStoreError` (`platform/failures.ts`) in `Effect.fn`'s pipeline, unless the endpoint
  declares `UpstreamUnavailable` and the client can retry. No per-file `run` helpers.

### Running effects

- `Effect.runPromise`, `runPromiseExit`, `runFork` and `runSync` appear only in `main.ts` and in
  tests. Test support files (`testing.ts`) count as tests: only `*.test.ts` files may import
  them, and the repository policy checks that.
- Code that a Promise library calls (better-auth hooks, BullMQ processors, Bun WebSocket
  handlers, eve tools, raw `HttpRouter` handlers) runs effects through the runner that the
  owning layer makes with `makeRunner()` (`platform/runtime.ts`, on `FiberSet`). Its fibers keep
  the layer's context, and closing the layer's scope interrupts them.
- Background work is forked in the owning layer's scope with `Effect.forkScoped`, or in a
  `FiberSet`. No `void promise()`.

### Time

- Effect code reads time with `Clock.currentTimeMillis` or `DateTime.now`. Pure functions take
  the current time as an argument. Tests control time with `TestClock` from `effect/testing`.
- SQL may still use `now()` for row timestamps that the database owns.
- Code that the API only ships as text to run elsewhere is out of scope: the tracking snippet
  (`http/tracking-script.ts`) runs in the visitor's browser and the capture script
  (`browser-evidence/runner/capture-script.ts`) in a sandbox. They read the clock where they run.

### HTTP

- Every endpoint with a JSON request and response is in an `HttpApi`. Endpoints that clients
  must not see go in a separate internal `HttpApi`, not in the client-safe contract.
- Raw `HttpRouter` routes are only for proxies, streams, WebSockets and non-JSON bodies.
- Handlers decode input, read the caller, call one or more services, and map typed errors. They
  hold no business rules.

### Enforcement

The `comp` Oxlint plugin enforces these rules in `apps/api/src`, and `tools/repository-policy.ts`
checks file names:

- `comp/no-effect-run`: no `Effect.run*` outside `main.ts` and tests.
- `comp/no-error-subclass`: no `class … extends Error`.
- `comp/no-gen-wrapper`: no function whose body is only `Effect.gen(...)`.
- `comp/no-void-promise`: no `void` on a call result.
- `comp/no-wall-clock`: no `Date.now()` and no `new Date()` without arguments outside
  `platform/` and tests.
- `comp/no-await-in-domains`: no `async`, no `await` and no `Promise` type reference in
  `domains/` outside adapter files (`*-pg.ts`, `*-bullmq.ts`, `*-adapter.ts`), tests and
  `testing.ts`. A port or service returns Effects. A shape that only describes a Promise library
  for adapter code (a Prisma transaction context, an SDK slice, a client) is declared in an
  adapter file.
- Repository policy (`tools/repository-policy.ts`): kebab-case file names, no source file over
  350 lines without a listed exception (the list is empty), and only tests import `testing.ts`.

The rules are errors: `bun run lint` denies warnings, so a warning baseline would fail the same
way. The file policy also covers `packages/core/src/api`. `tools/lint.test.ts` runs each rule
through the real Oxlint CLI on code it must reject and code it must allow.

## Migration

The plan was one PR per step, with `bun run check` passing after each one. As built (2026-12),
all eight steps landed together on the branch `effect-adr-0062`, because the steps touch the
same files and the folder move (step 5) had to come first for the domains to be migrated in
parallel. `bun run check` passes on the result, including the Postgres integration suites.

1. **Stop the leaks.** Add `platform/runtime.ts` with the `FiberSet` run function. Replace every
   `Effect.run*` in the app and every `void promise()`. Turn on `comp/no-effect-run` and
   `comp/no-void-promise`.
2. **Spans.** Change every service method to `Effect.fn("Service.method")`. Turn on
   `comp/no-gen-wrapper`.
3. **Errors.** Replace `extends Error` classes and `throw` in Effect code with
   `Schema.TaggedError`. Replace the six `run` helpers with the shared combinator. Turn on
   `comp/no-error-subclass`.
4. **Layer wiring.** Provide shared services once in `main.ts`. Rename `.live` and `*Live` to
   `layer`.
5. **Folders and names.** Move one domain at a time into `domains/<domain>/` with kebab-case
   names, and split the large files. Turn on the file-name policy at the end.
6. **Effect store ports.** Change one domain's store port to return `Effect` at a time, and move
   its domain code off `async`. Turn on `comp/no-await-in-domains` per finished domain.
7. **Time.** Change `Date` reads to `Clock` and `DateTime` while each domain is open for step 6.
   Turn on `comp/no-wall-clock`.
8. **HTTP.** Move JSON routes from raw handlers into an `HttpApi`, and split `http/routes.ts`
   and the contract file.

## Consequences

- Every request and job has spans down to the store call. Shutdown interrupts all work, and
  logs from every path use the app's logger.
- Store and upstream failures have types. An endpoint can choose a 503 and a retry instead of a
  500.
- Tests can use `TestClock` and layers, so the hand-made `now` arguments and the second
  `make*` construction paths go away.
- The migration is large. It touches most files in `apps/api`, and steps 5 and 6 cause merge
  conflicts with work in progress. Do them one domain at a time, and do not start a domain that
  has open work.
- The file names in `apps/api` match the rest of the monorepo, and the file name shows the
  domain.
- The Postgres adapters still use `pg` and Prisma. A move to `effect/sql` is not part of this
  decision: Prisma owns the schema (ADR 0005).
