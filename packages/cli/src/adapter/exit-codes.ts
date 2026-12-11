// Stable exit codes. Adapters and commands import these constants
// so callers (CI, scripts) can rely on a consistent contract.
//
// EXIT_FAILURE = 1 is the universal "command failed" code: validate-config
// uses it for validation errors, scan uses it when failOnScoreAbove is
// exceeded. M1 does not distinguish failure modes by code; the stderr
// message carries the reason.
export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_RUNTIME_ERROR = 3;
