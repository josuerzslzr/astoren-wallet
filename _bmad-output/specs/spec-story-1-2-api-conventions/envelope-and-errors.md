# Envelope and errors (Story 1.2)

Shapes and mappings for CAP-3 to CAP-6 and CAP-11. AD-21 is the authority. Where it differs, this spec records the amendment and the reason.

## Shapes

| Outcome | HTTP | Body |
|---|---|---|
| Success, handler returns object or array | Nest default (GET 200, POST 201) | `{ "returnCode": 0, "body": <object \| array> }` |
| Success, handler returns nothing | Nest default | `{ "returnCode": 0 }` (amends AD-21: `body` optional on success, user decision) |
| Error | From the error class | `{ "returnCode": <3-digit>, "errorMessage": "<developer text>", "body"?: <typed per returnCode> }` |
| `@RawResponse()` route (probes, `/docs`, later partner routes) | As the handler sets it | Unwrapped |

`errorMessage` is developer and log text, never shown to users. The web client maps `returnCode` (and `body`) to copy.

## returnCode inventory

One `as const` object, `ReturnCode`, in `packages/contracts`, plus the module range table from AD-21. Story 1.2 allocates only these codes. Later stories add codes in their module's range.

| Code | Name | HTTP | `body` | Source |
|---|---|---|---|---|
| 0 | `Ok` | Nest default | handler result, optional | interceptor |
| 100 | `ValidationFailed` | 400 | `{ issues: [{ path: (string \| number)[], code: string, message: string }] }` | pipe `exceptionFactory` |
| 101 | `Unauthenticated` | 401 | — | reserved; the guard arrives in 1.6 |
| 102 | `Forbidden` | 403 | — | typed error |
| 103 | `RouteNotFound` | 404 | — | Nest `NotFoundException` |
| 104 | `MalformedRequest` | Nest's status (400 bad JSON, 413 too large, …) | — | Nest `HttpException` from body parsing; `errorMessage` is always `"Malformed request"`, because the parser's message can quote the body (amended 2026-11-29) |
| 199 | `Unexpected` | 500 | — | any non-typed error |

## Error flow

- Typed errors live in wallet-api: a base class carrying `returnCode`, `httpStatus`, `errorMessage` and an optional `body`. Each kind is a subclass in its owning module. In 1.2 those are only the `platform` ones above.
- One global exception filter handles everything. It maps a typed error to its fields, a Nest `HttpException` per the table (any unmapped one becomes 199 with its own status), and anything else to 500 / 199. It logs non-typed errors with their stack. The response never carries a stack.
- The success interceptor wraps the handler result. A route with `@RawResponse()` metadata skips both the wrapping and the error envelope.

## OpenAPI

- `@ApiEnvelope(bodySchema?)` composes `@ApiResponse({ standardSchema })` with the success envelope around `bodySchema`, and the error envelope schema for the route's error statuses (`docs/openapi-from-zod.md` follow-ups).
- Every contract schema carries `.meta({ id })`. A unit test fails on duplicate ids.

## Edge cases

| Input | Expected |
|---|---|
| Handler returns `[]` | `{ returnCode: 0, body: [] }` |
| Handler returns `undefined` | `{ returnCode: 0 }` |
| Body fails schema on a nested field | 400, code 100, `issues[0].path` names the nested path |
| Invalid JSON body | 400, code 104 |
| Unknown route | 404, code 103 |
| Handler throws `new Error("db down")` | 500, code 199, generic `errorMessage`; stack in the log only |
| Error thrown on a `@RawResponse()` route | Not enveloped; Nest's default handling for that route |
