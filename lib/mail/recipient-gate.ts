// Staging shares its database with real addresses and the Resend quota with other products, so an empty list delivers to nobody.
export function isRecipientAllowed(to: string, env: Record<string, string | undefined>): boolean {
  if (env.VERCEL_ENV !== 'preview') {
    return true;
  }
  const recipient = to.trim().toLowerCase();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(recipient)) {
    return false;
  }
  const domain = recipient.slice(recipient.indexOf('@'));
  return (env.RESEND_RECIPIENT_ALLOWLIST ?? '')
    .split(',')
    .map(entry => entry.trim().toLowerCase())
    .some(entry => entry === recipient || entry === domain);
}
