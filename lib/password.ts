/**
 * What makes a password unacceptable, in one place.
 *
 * There are two screens that set a password — Settings, for somebody already
 * signed in, and the reset screen, for somebody locked out — and they must
 * agree. A rule enforced in one and not the other produces the worst kind of
 * bug report: "it let me pick it the first time".
 *
 * Six characters is Supabase's own default minimum. Asking for more here
 * would be a rule the server does not share, so a password this file accepts
 * is a password the server accepts.
 */
export const PASSWORD_MIN = 6;

export function passwordProblem(password: string, confirmation?: string): string | null {
  if (password.length < PASSWORD_MIN) {
    return `Use at least ${PASSWORD_MIN} characters.`;
  }
  if (confirmation !== undefined && password !== confirmation) {
    return 'Please re-enter the same password.';
  }
  return null;
}
