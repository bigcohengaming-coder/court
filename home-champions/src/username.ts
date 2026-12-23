/** A username as it is kept, or null if it cannot be one. The database decides, by the same rule:
 * app.clean_username in migration 010. */
export function cleanUsername(typed: string): string | null {
  const cleaned = typed.normalize('NFKC').toLowerCase().trim()
  return /^[a-z0-9א-ת._-]{2,20}$/.test(cleaned) ? cleaned : null
}
