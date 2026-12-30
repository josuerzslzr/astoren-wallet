# OpenAPI from zod v4 on NestJS 12

Story 1.1 spike (CAP-6). Status: decided.

## Decision

Use **`@nestjs/swagger` 12 reading the Standard Schema `schema` route option directly**. No `z.toJSONSchema` glue, no `nestjs-zod`, no class-validator.

A route declares its zod schema once:

```ts
@Post('echo')
echo(@Body({ schema: spikeEchoRequestSchema }) body: SpikeEchoRequest) { … }
```

That one schema both validates the body (`StandardSchemaValidationPipe`, registered as `APP_PIPE` in `AppModule`) and appears in the OpenAPI document.

## How it works

- `@nestjs/common` 12 stores `schema` in the route-argument metadata.
- `@nestjs/swagger` 12 reads that metadata (`ParameterMetadataAccessor` → `standardSchema`). It converts it with the schema's own `~standard.jsonSchema.input({ target: 'openapi-3.0' })`, which is the StandardJSONSchemaV1 interface that zod 4 implements.
- A schema with `.meta({ id: 'SpikeEchoRequest' })` becomes `#/components/schemas/SpikeEchoRequest`, and the request body is a `$ref` to it. A schema without an `id` is inlined.
- zod's `.describe()`, `min`/`max`, `int()` and `.default()` carry over as `description`, `minLength`/`maxLength`, `type: integer` + `minimum`/`maximum`, and `default`. `required` reflects the input type, so a field with a default is optional.

## What was tried

| Approach | Result |
|---|---|
| Built-in: `@Body({ schema })` + `SwaggerModule.createDocument(app, config)` with no options | Works. Clean `$ref` plus a named component. **Chosen.** |
| `standardSchemaConverter` document option wrapping `z.toJSONSchema(schema, { target: 'openapi-3.0', io })` | Works, but the raw output nests `definitions` with synthetic `__schemaN` ids and needs extra normalisation to land in `components.schemas`. Only worth it if we need a custom conversion later. |
| `nestjs-zod`, class-validator DTOs | Ruled out by AD-22. |

## Where it lives

- Sample schema: `packages/contracts/src/spike.schema.ts` (`spikeEchoRequestSchema`).
- Sample route: `apps/wallet-api/src/platform/spike.controller.ts` (`POST /api/spike/echo`).
- Document setup: `apps/wallet-api/src/openapi.setup.ts`. It serves Swagger UI at `/api/docs` and the JSON at `/api/docs-json` (under the `/api` global prefix since Story 1.3).
- Test: `apps/wallet-api/test/openapi.setup.test.ts` asserts that the `$ref` and the component's constraints are in `/api/docs-json` and that invalid bodies get a 400.

Try it locally:

```sh
pnpm --filter wallet-api build && pnpm --filter wallet-api start
curl -s localhost:3000/api/docs-json | grep spike
```

## Follow-ups for Story 1.2

Done in Story 1.2 unless noted:

- **Response schemas:** `@ApiEnvelope(bodySchema?, { status, errors })` (`apps/wallet-api/src/platform/api-envelope.decorator.ts`) composes `@ApiResponse({ standardSchema })`. It documents `successEnvelope(bodySchema)` from `@astoren/contracts` (component `<BodyId>Envelope`, with `body` as a `$ref` to the body) and `ErrorEnvelope` for each error status (400 and 500 by default).
- **Component ids:** every contract schema has a `.meta({ id })`. `packages/contracts/test/meta-ids.test.ts` walks the exports and the schemas nested in them, and fails on a duplicate id. zod's registry would silently overwrite one.
- **Error shape:** the global `StandardSchemaValidationPipe` has an `exceptionFactory` that throws `ValidationFailedError`. The exception filter answers it as 400 `{ returnCode: 100, errorMessage, body: { issues: [{ path, code, message }] } }`.
- **Query and params:** `@Query({ schema })` and `@Param({ schema })` validate through the same pipe (`apps/wallet-api/test/envelope.test.ts`). Their OpenAPI expansion is still to check when the first real GET with a query lands.
- **Spike removal:** still open. Delete `SpikeController` and `spike.schema.ts` in Story 1.6, when `/me` lands.
- **Output vs input:** unchanged. Keep transforms out of contract schemas.
