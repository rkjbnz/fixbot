# Project Context for FixBot

> This file tells FixBot about your project's conventions, architecture,
> and patterns so it can generate better fixes. Edit it to match your codebase.

## Architecture

- **Framework**: Express.js (Node 20) with TypeScript
- **Database**: PostgreSQL via Prisma ORM
- **Queue**: Bull (Redis-backed) for async jobs
- **Frontend**: React 18 with Next.js

## Conventions

### Error Handling
- Use the `Result<T, E>` pattern from `src/lib/result.ts` — never throw exceptions in business logic.
- HTTP controllers catch errors and map them to `ApiError` responses via `src/middleware/errorHandler.ts`.
- All database operations should be wrapped in try/catch at the repository layer.

### Code Style
- Prefer `const` over `let`. Never use `var`.
- Use named exports, not default exports.
- All public functions must have JSDoc comments.
- Use `zod` for runtime validation at API boundaries.

### Testing
- Tests live next to source files: `foo.ts` → `foo.test.ts`
- Use `vitest` for unit tests, `supertest` for API integration tests.
- All bug fixes must include a regression test.

### Git
- Branch names: `type/ISSUE-ID-brief-description`
- Commit messages follow Conventional Commits.

## Service Map

| Service | Repo Path | Deployed As |
|---------|-----------|-------------|
| API Gateway | `services/api-gateway/` | `api-gateway` in Datadog |
| Payment Service | `services/payments/` | `payment-service` in Sentry |
| Auth Service | `services/auth/` | `auth-service` in Datadog |
| Web Frontend | `apps/web/` | `web-frontend` in Sentry |

## Known Patterns

- **Rate limiting errors**: Usually caused by missing Redis connection. Check `config/redis.ts` first.
- **Prisma timeout errors**: Often caused by missing connection pool config. See `prisma/schema.prisma`.
- **CORS issues**: All CORS config is in `services/api-gateway/src/middleware/cors.ts`.
