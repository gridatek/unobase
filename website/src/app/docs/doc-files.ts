/**
 * The Markdown files the site renders, by their path in the repository, each loaded on demand (the build's text
 * loader for .md: the file's content as a string). The build checks this list against docs/ (app.routes.server.ts):
 * a doc added there and not here fails it.
 */
export const DOC_FILES: Record<string, () => Promise<{ default: string }>> = {
  'README.md': () => import('../../../../README.md'),
  'docs/README.md': () => import('../../../../docs/README.md'),
  'docs/auth/account.md': () => import('../../../../docs/auth/account.md'),
  'docs/auth/authentication.md': () => import('../../../../docs/auth/authentication.md'),
  'docs/auth/better-auth.md': () => import('../../../../docs/auth/better-auth.md'),
  'docs/auth/external-auth.md': () => import('../../../../docs/auth/external-auth.md'),
  'docs/auth/login-server.md': () => import('../../../../docs/auth/login-server.md'),
  'docs/auth/passwordless.md': () => import('../../../../docs/auth/passwordless.md'),
  'docs/auth/plugins.md': () => import('../../../../docs/auth/plugins.md'),
  'docs/auth/social-login.md': () => import('../../../../docs/auth/social-login.md'),
  'docs/auth/two-factor.md': () => import('../../../../docs/auth/two-factor.md'),
  'docs/contributing/architecture.md': () => import('../../../../docs/contributing/architecture.md'),
  'docs/contributing/development-and-testing.md': () =>
    import('../../../../docs/contributing/development-and-testing.md'),
  'docs/contributing/limits.md': () => import('../../../../docs/contributing/limits.md'),
  'docs/contributing/repository.md': () => import('../../../../docs/contributing/repository.md'),
  'docs/database/database-structure.md': () => import('../../../../docs/database/database-structure.md'),
  'docs/database/dates.md': () => import('../../../../docs/database/dates.md'),
  'docs/database/migrations.md': () => import('../../../../docs/database/migrations.md'),
  'docs/database/openapi.md': () => import('../../../../docs/database/openapi.md'),
  'docs/database/types.md': () => import('../../../../docs/database/types.md'),
  'docs/deploy/README.md': () => import('../../../../docs/deploy/README.md'),
  'docs/deploy/backend-oracle-cloud.md': () => import('../../../../docs/deploy/backend-oracle-cloud.md'),
  'docs/deploy/backups.md': () => import('../../../../docs/deploy/backups.md'),
  'docs/deploy/email-provider.md': () => import('../../../../docs/deploy/email-provider.md'),
  'docs/deploy/frontend-cloudflare.md': () => import('../../../../docs/deploy/frontend-cloudflare.md'),
  'docs/deploy/hosted-postgres.md': () => import('../../../../docs/deploy/hosted-postgres.md'),
  'docs/deploy/storage-r2.md': () => import('../../../../docs/deploy/storage-r2.md'),
  'docs/features/admin.md': () => import('../../../../docs/features/admin.md'),
  'docs/features/email.md': () => import('../../../../docs/features/email.md'),
  'docs/features/jobs.md': () => import('../../../../docs/features/jobs.md'),
  'docs/features/realtime.md': () => import('../../../../docs/features/realtime.md'),
  'docs/features/storage.md': () => import('../../../../docs/features/storage.md'),
  'docs/get-started/backend.md': () => import('../../../../docs/get-started/backend.md'),
  'docs/get-started/cli.md': () => import('../../../../docs/get-started/cli.md'),
  'docs/get-started/client.md': () => import('../../../../docs/get-started/client.md'),
  'docs/get-started/configuration.md': () => import('../../../../docs/get-started/configuration.md'),
  'docs/get-started/first-table.md': () => import('../../../../docs/get-started/first-table.md'),
  'docs/get-started/frontend-and-backend-apart.md': () =>
    import('../../../../docs/get-started/frontend-and-backend-apart.md'),
  'docs/get-started/sql-to-node.md': () => import('../../../../docs/get-started/sql-to-node.md'),
  'docs/get-started/supabase.md': () => import('../../../../docs/get-started/supabase.md'),
};
