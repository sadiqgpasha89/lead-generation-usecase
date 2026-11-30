export const ERROR_STATUS = {
  VALIDATION_ERROR: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  POLICY_BLOCKED: 409,
  APPROVAL_REQUIRED: 409,
  RATE_LIMITED: 429,
  BUDGET_EXCEEDED: 429,
  PAYLOAD_TOO_LARGE: 413,
  INVALID_SIGNATURE: 401,
  PROVIDER_UNAVAILABLE: 503,
  INVALID_OUTPUT: 502,
  INTERNAL: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

/** An error whose message is safe to show to the caller. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
    this.name = "AppError";
  }
  get status(): number {
    return ERROR_STATUS[this.code];
  }
}

export const notFound = (what = "Record"): AppError => new AppError("NOT_FOUND", `${what} was not found.`);
export const invalid = (message: string, details: string[] = []): AppError => new AppError("VALIDATION_ERROR", message, details);
export const conflict = (message: string): AppError => new AppError("CONFLICT", message);
export const blocked = (message: string, details: string[] = []): AppError => new AppError("POLICY_BLOCKED", message, details);
