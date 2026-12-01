import { NextResponse } from 'next/server';

// Canonical API error envelope. Every error response from `app/api/v1/*` returns
// this shape so clients (CLI, AI agents, frontend) can branch on `error.code`
// rather than parsing `error.message`.

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode
    message: string
    details?: unknown
    request_id?: string
  }
}

export const API_ERROR_CODES = {
  // 4xx
  BAD_REQUEST: 'bad_request',
  VALIDATION_FAILED: 'validation_failed',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  METHOD_NOT_ALLOWED: 'method_not_allowed',
  CONFLICT: 'conflict',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency_key_required',
  IDEMPOTENCY_KEY_INVALID: 'idempotency_key_invalid',
  RATE_LIMITED: 'rate_limited',

  // ATC domain (BK-18) — semantic cross-entity failures that the generic
  // validation_failed/conflict codes cannot disambiguate for API consumers.
  AC_OUTSIDE_USER_STORY: 'ac_outside_user_story',
  MODULE_OUTSIDE_PROJECT_SUBTREE: 'module_outside_project_subtree',
  STEPS_POSITION_INVALID: 'steps_position_invalid',
  SLUG_COLLISION: 'slug_collision',

  // Tests domain (BK-27) — a Test chain must reference at least one ATC;
  // distinct from validation_failed so API consumers can branch on it.
  CHAIN_EMPTY: 'chain_empty',

  // Tests domain (BK-28, reorder) — the submitted chain is not the Test's exact
  // step set (`chain_mismatch`, with details.missing / details.extra), or is
  // structurally invalid: empty or with duplicate step ids (`chain_invalid`).
  CHAIN_MISMATCH: 'chain_mismatch',
  CHAIN_INVALID: 'chain_invalid',

  // Runs domain (BK-34) — a Run can only start when the Test has at least one
  // executable step, and the chosen environment must belong to the Test's
  // Project. Distinct from validation_failed so API consumers can branch on them.
  NO_EXECUTABLE_STEPS: 'no_executable_steps',
  ENVIRONMENT_INVALID: 'environment_invalid',

  // Billing domain (BK-230) — self-serve plan upgrade + Free-plan project cap.
  PLAN_NOT_UPGRADABLE: 'plan_not_upgradable',
  SEAT_QUANTITY_INVALID: 'seat_quantity_invalid',
  CHECKOUT_IN_PROGRESS: 'checkout_in_progress',
  PROJECT_LIMIT_REACHED: 'project_limit_reached',
  SEAT_LIMIT_REACHED: 'seat_limit_reached',
  PAYMENT_PROCESSOR_UNAVAILABLE: 'payment_processor_unavailable',

  // Billing domain (BK-231) — billing details, payment method, invoices, renewal
  // retry. Distinct codes so API consumers can branch without parsing messages.
  NO_ACTIVE_SUBSCRIPTION: 'no_active_subscription',
  RETRY_NOT_AVAILABLE: 'retry_not_available',
  PAYMENT_DECLINED: 'payment_declined',
  INVOICE_PDF_UNAVAILABLE: 'invoice_pdf_unavailable',

  // Billing domain (BK-233) — downgrade, cancel, resubscribe, and the write lock
  // on projects over the effective plan's limit (SQLSTATE 45701).
  PLAN_CHANGE_NOT_AVAILABLE: 'plan_change_not_available',
  DOWNGRADE_PREVIEW_STALE: 'downgrade_preview_stale',
  RESUBSCRIBE_NOT_AVAILABLE: 'resubscribe_not_available',
  PROJECT_READ_ONLY: 'project_read_only',

  // Test Plans domain (BK-203) — a Test added to a Plan must belong to the
  // Plan's own project (derived via its chained ATCs). Distinct from
  // validation_failed so API consumers can branch on it, same shape as
  // module_outside_project_subtree above.
  TEST_OUTSIDE_PLAN_PROJECT: 'test_outside_plan_project',

  EXPORT_TOO_LARGE: 'export_too_large',

  // Run evidence uploads (BK-593) - route-level refusals that carry their own status:
  // 413 above the per-file limit, 415 outside PNG/JPEG/WebP, 422 when a step or Run quota
  // is full, 503 when Storage cannot be reached (safe to retry).
  FILE_TOO_LARGE: 'file_too_large',
  UNSUPPORTED_MEDIA_TYPE: 'unsupported_media_type',
  ATTACHMENT_LIMIT_EXCEEDED: 'attachment_limit_exceeded',
  STORAGE_UNAVAILABLE: 'storage_unavailable',

  // 5xx
  INTERNAL_ERROR: 'internal_error',
  UPSTREAM_ERROR: 'upstream_error',
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

const DEFAULT_STATUS: Record<ApiErrorCode, number> = {
  bad_request: 400,
  validation_failed: 422,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  idempotency_key_required: 400,
  idempotency_key_invalid: 400,
  rate_limited: 429,
  ac_outside_user_story: 422,
  module_outside_project_subtree: 422,
  steps_position_invalid: 422,
  slug_collision: 409,
  chain_empty: 422,
  chain_mismatch: 422,
  chain_invalid: 422,
  no_executable_steps: 422,
  environment_invalid: 422,
  plan_not_upgradable: 422,
  seat_quantity_invalid: 422,
  checkout_in_progress: 409,
  project_limit_reached: 422,
  seat_limit_reached: 422,
  payment_processor_unavailable: 503,
  no_active_subscription: 409,
  retry_not_available: 409,
  payment_declined: 402,
  invoice_pdf_unavailable: 409,
  plan_change_not_available: 409,
  downgrade_preview_stale: 409,
  resubscribe_not_available: 409,
  project_read_only: 422,
  test_outside_plan_project: 422,
  export_too_large: 422,
  file_too_large: 413,
  unsupported_media_type: 415,
  attachment_limit_exceeded: 422,
  storage_unavailable: 503,
  internal_error: 500,
  upstream_error: 502,
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details?: unknown;
  readonly headers?: Record<string, string>;

  constructor(
    code: ApiErrorCode,
    message: string,
    opts: { status?: number, details?: unknown, headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = opts.status ?? DEFAULT_STATUS[code];
    this.details = opts.details;
    this.headers = opts.headers;
  }
}

export function errorResponse(
  err: ApiError,
  opts: { requestId?: string } = {},
): NextResponse<ApiErrorBody> {
  const body: ApiErrorBody = {
    error: {
      code: err.code,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
      ...(opts.requestId ? { request_id: opts.requestId } : {}),
    },
  };
  return NextResponse.json(body, { status: err.status, ...(err.headers ? { headers: err.headers } : {}) });
}
