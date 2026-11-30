export const GUEST_EMAIL_DOMAIN = "carely.invalid";

export function isGuestAccount(ownerEmail: string) {
  return ownerEmail.toLowerCase().endsWith(`@${GUEST_EMAIL_DOMAIN}`);
}
