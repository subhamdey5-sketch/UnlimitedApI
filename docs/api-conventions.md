# API Conventions: PR Review Copilot

> **Status:** Active Backend Contract  
> **Applies to:** All `/api/*` endpoints in `/server`

---

## 1. Base Path, Auth & CSRF

- All API routes are mounted under `/api`.
- **Authentication:** `httpOnly`, `SameSite=Strict` (`Secure` in production) JWT cookies (`pr_access`, `pr_refresh`). Bearer tokens in `Authorization` headers or `localStorage` are not used.
- **CSRF Protection:** All state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) require a valid `pr_csrf` cookie paired with a matching `X-CSRF-Token` request header and strict `Origin` matching `CLIENT_ORIGIN`.
- **Ownership Isolation (`user_id`):** Every user-scoped resource query filters by `userId = req.authUser.id`. Attempting to read, stream, mutate, or publish another user's `review_run` or `finding` **must return `404 Not Found`** (never `403`, to avoid resource existence leaks).

---

## 2. Input Validation (Zod)

- Every route validates `req.body`, `req.query`, and route `req.params` (UUIDs) with Zod schemas before business logic runs.
- Unknown or malformed fields are stripped or rejected with `400 Bad Request` (`VALIDATION_ERROR`).

---

## 3. Single Error Format with Codes

Every error response (`4xx` and `5xx`) uses one canonical JSON envelope:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable summary without secrets or stack traces.",
    "details": [
      {
        "path": "prUrl",
        "message": "Invalid GitHub PR URL."
      }
    ]
  }
}
```

- `error.code`: Stable uppercase `SNAKE_CASE` machine-readable code.
- `error.message`: Safe, user-facing description (never leaks stack traces, tokens, or account existence).
- `error.details`: Optional array of field-level validation issues (only present on `VALIDATION_ERROR`).

### Standard Error Codes

| HTTP Status | `error.code`                  | Meaning                                                                      |
| :---------- | :---------------------------- | :--------------------------------------------------------------------------- |
| `400`       | `VALIDATION_ERROR`            | Zod validation failed or unsupported input (e.g. disallowed file extension)  |
| `400`       | `INSUFFICIENT_GITHUB_SCOPES`  | GitHub PAT lacks required PR/repo scopes                                     |
| `400`       | `GITHUB_TOKEN_REQUIRED`       | Action requires a saved GitHub PAT                                           |
| `400`       | `UNVERIFIED_FINDING`          | Cannot approve or post a finding whose file/lines failed verification        |
| `400`       | `NO_APPROVED_FINDINGS`        | No approved & verified findings exist to post                                |
| `400`       | `INVALID_TOKEN`               | Email verification or password reset token is invalid or expired             |
| `401`       | `UNAUTHORIZED`                | Missing, expired, or revoked authentication session                          |
| `401`       | `INVALID_CREDENTIALS`         | Wrong email, wrong password, or locked account (generic message)             |
| `403`       | `CSRF_INVALID`                | Missing or mismatched `X-CSRF-Token` / `Origin`                              |
| `404`       | `NOT_FOUND`                   | Route or owned resource not found (including another user's ID)              |
| `409`       | `CONFLICT`                    | State conflict (e.g. finding already posted to GitHub)                       |
| `413`       | `PAYLOAD_TOO_LARGE`           | Request body exceeds size limit                                              |
| `429`       | `RATE_LIMITED`                | Per-IP, per-email, or per-user run limit exceeded (`Retry-After` header set) |
| `429`       | `DAILY_GEMINI_QUOTA_EXCEEDED` | Global daily Gemini call cap reached (`Retry-After` header set)              |
| `502`       | `UPSTREAM_GITHUB_ERROR`       | GitHub REST API failed after retries                                         |
| `500`       | `INTERNAL_ERROR`              | Unhandled server failure (details redacted)                                  |

---

## 4. HTTP Status Codes

| Code                    | Usage                                                                                                                             |
| :---------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| `200 OK`                | Successful read, update, confirmation preview, idempotent no-op, logout, export, delete                                           |
| `201 Created`           | Resource created (`POST /api/runs`, `POST /api/github/token` on initial save)                                                     |
| `202 Accepted`          | Non-enumerating async requests (`POST /api/auth/signup`, `POST /api/auth/forgot-password`, `POST /api/auth/request-verification`) |
| `400 Bad Request`       | Validation error, disallowed upload extension, missing consent, invalid token                                                     |
| `401 Unauthorized`      | Unauthenticated, invalid credentials, expired/reused refresh session                                                              |
| `403 Forbidden`         | CSRF or Origin mismatch                                                                                                           |
| `404 Not Found`         | Unknown route or resource not owned by `req.authUser.id`                                                                          |
| `409 Conflict`          | Immutable state transition (e.g., editing an already-posted finding)                                                              |
| `413 Payload Too Large` | Request body exceeds Express limit                                                                                                |
| `429 Too Many Requests` | Rate limit or daily Gemini cap exceeded; always includes integer `Retry-After` header (seconds)                                   |

---

## 5. Cursor Pagination

List endpoints (e.g. `GET /api/runs`) use opaque cursor pagination over deterministic `(created_at DESC, id DESC)` ordering:

- **Query parameters (Zod-validated):**
  - `limit`: integer `1..50` (default `20`)
  - `cursor`: optional UUID of the last item from the previous page
- **Response envelope:**

```json
{
  "runs": [ ... ],
  "nextCursor": "550e8400-e29b-41d4-a716-446655440000"
}
```

- `nextCursor` is `null` when no more items remain.

---

## 6. Rate Limits & Global Quotas

- **Auth endpoints:** `5` login attempts per `15 minutes` per IP and per normalized email.
- **Review runs (`POST /api/runs`):** `10` runs per `hour` per `user_id`, returning `429` (`RATE_LIMITED`) with `Retry-After` header.
- **Global Gemini daily cap:** Hard daily cap on Gemini LLM calls across all runs (`DAILY_GEMINI_CALL_CAP`, configurable via env, default `500`/day), returning `429` (`DAILY_GEMINI_QUOTA_EXCEEDED`) with `Retry-After` seconds until UTC midnight.
