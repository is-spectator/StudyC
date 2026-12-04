import { AuthApiError } from "../auth/api.ts";

const rejectedStatuses: Record<string, readonly number[]> = {
  invalid_input: [400, 422], invalid_request: [400, 422], payload_too_large: [413],
  not_found: [404], forbidden: [403], origin_forbidden: [403], csrf_invalid: [403],
  version_conflict: [409], idempotency_conflict: [409], job_conflict: [409],
};

/** Only known pre-commit rejections may discard an operation's replay identity.
 * A same-account revalidation can raise account_mismatch/409 after the server
 * committed, so status alone does not establish that a mutation failed. */
export function isDefiniteStudyMutationRejection(error: unknown): error is AuthApiError {
  return error instanceof AuthApiError && Object.hasOwn(rejectedStatuses, error.code)
    && rejectedStatuses[error.code].includes(error.status);
}
