import { isIP } from 'node:net';

import { DOCS } from './docs.ts';

/** The headers proxies put the browser's address in, the most telling first. */
const PROXY_HEADERS = ['cf-connecting-ip', 'fly-client-ip', 'x-real-ip', 'x-forwarded-for', 'forwarded'];

interface Asked {
  req: { header(name: string): string | undefined };
  remoteAddress?: string | undefined;
}

/**
 * {@link clientAddress}, for the limits per address. Says once that a proxy passes the requests on and nothing names its
 * header: the proxy's address stands for every visitor's.
 */
export function addressForLimits(header: string, log: (line: string) => void): (c: Asked) => string {
  let said = header !== '';
  return (c) => {
    const proxy = said ? undefined : PROXY_HEADERS.find((name) => c.req.header(name));
    if (proxy) {
      said = true;
      log(
        `warning: a proxy passes the requests on (${proxy}), and apps.<name>.client-address-header isn't set: all the visitors ` +
          `share the limits of one address (${DOCS}/auth/login-server.md#limits-per-address)`,
      );
    }
    return clientAddress(c, header);
  };
}

/**
 * The browser's address (docs/auth/login-server.md, "Limits per address"): behind a proxy, the header it names
 * (`apps.<name>.client-address-header`; a list such as X-Forwarded-For: its last address, the one the proxy added). Without
 * that header, or with no address in it (the backend reached without its proxy): the connection's, each its own count
 * rather than one shared by all of them. '' when unknown.
 */
export function clientAddress(c: Asked, header: string): string {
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
