/**
 * TLS on a running PostgreSQL container, with a certificate from an authority of its own, as some hosted databases have
 * (docs/deploy/hosted-postgres.md, "A provider with its own certificate authority").
 */
import { execFileSync } from 'node:child_process';

/** Turns TLS on in the container, for these host names; returns the authority's certificate (PEM). */
export function ownAuthority(container: string, names: readonly string[]): string {
  const script = `set -e
    cd "$PGDATA"
    openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Test authority" -keyout ca.key -out ca.crt 2> /dev/null
    openssl req -newkey rsa:2048 -nodes -subj "/CN=database" -keyout server.key -out server.csr 2> /dev/null
    printf 'subjectAltName=${names.map((name) => `DNS:${name}`).join(',')}' > server.ext
    openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 2 -extfile server.ext -out server.crt 2> /dev/null
    chown postgres server.key server.crt
    chmod 600 server.key
    gosu postgres psql -q -U "$POSTGRES_USER" -d postgres -c "ALTER SYSTEM SET ssl = on" -c "SELECT pg_reload_conf()" > /dev/null
    cat ca.crt`;
  return execFileSync('docker', ['exec', container, 'bash', '-c', script], { encoding: 'utf8' });
}
