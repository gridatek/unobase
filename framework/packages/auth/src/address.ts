import { isIP } from 'node:net';

/**
 * The browser's address (docs/auth/login-server.md, "Limits per address"): behind a proxy, the header it names
 * (`backend.client-address-header`; a list such as X-Forwarded-For: its last address, the one the proxy added). Without
 * that header, or with no address in it (the backend reached without its proxy): the connection's, each its own count
 * rather than one shared by all of them. '' when unknown.
 */
export function clientAddress(
  c: { req: { header(name: string): string | undefined }; remoteAddress?: string },
  header: string,
): string {
  if (header) {
    const last = (c.req.header(header) ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .at(-1);
    if (last && isIP(last)) return last;
  }
  return c.remoteAddress ?? '';
}
