import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScLink } from '@semantic-components/ui';
import {
  SiActivityIcon,
  SiArrowDownIcon,
  SiArrowRightIcon,
  SiBookOpenIcon,
  SiBracesIcon,
  SiCalendarClockIcon,
  SiDatabaseIcon,
  SiFolderOpenIcon,
  SiLayersIcon,
  SiLayoutDashboardIcon,
  SiListOrderedIcon,
  SiMailCheckIcon,
  SiShieldCheckIcon,
  SiSquareTerminalIcon,
} from '@semantic-icons/lucide-icons';

// The version builders get from npm: every @unobase package has it (one version, one release), the CLI's here.
import { version } from '../../../../../framework/packages/cli/package.json';
import { CodePanel } from '../../layout/code-panel';
import { Logo } from '../../layout/logo';
import { docs, GITHUB, LINKS } from '../../links';
import { SITE, Seo } from '../../seo/seo';

interface Feature {
  title: string;
  text: string;
  icon:
    | 'database'
    | 'braces'
    | 'book'
    | 'shield'
    | 'folder'
    | 'activity'
    | 'clock'
    | 'mail'
    | 'terminal'
    | 'list'
    | 'layers'
    | 'dashboard';
  link: { label: string; href: string; fragment?: string };
}

/** The packages' version, as the home page says it: 0.8 on npm, never a stale one (it is read at build time). */
function onNpm(packages: string): string {
  const [major, minor] = packages.split('.');
  return `${major}.${minor} on npm · MIT${major === '0' ? ' · not 1.0 yet' : ''}`;
}

@Component({
  selector: 'app-home-page',
  imports: [
    RouterLink,
    ScLink,
    CodePanel,
    Logo,
    SiActivityIcon,
    SiArrowDownIcon,
    SiArrowRightIcon,
    SiBookOpenIcon,
    SiBracesIcon,
    SiCalendarClockIcon,
    SiDatabaseIcon,
    SiFolderOpenIcon,
    SiLayersIcon,
    SiLayoutDashboardIcon,
    SiListOrderedIcon,
    SiMailCheckIcon,
    SiShieldCheckIcon,
    SiSquareTerminalIcon,
  ],
  templateUrl: './home-page.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  protected readonly site = SITE;
  protected readonly links = LINKS;
  protected readonly onNpm = onNpm(version);

  constructor() {
    inject(Seo).set({
      path: '/',
      title: SITE.title,
      description: SITE.description,
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'WebSite',
          name: SITE.name,
          url: SITE.url,
          description: SITE.description,
        },
        {
          '@context': 'https://schema.org',
          '@type': 'SoftwareSourceCode',
          name: SITE.name,
          description: SITE.description,
          url: SITE.url,
          codeRepository: GITHUB,
          programmingLanguage: ['TypeScript', 'SQL'],
          runtimePlatform: 'Node.js',
          license: 'https://opensource.org/licenses/MIT',
        },
      ],
    });
  }

  protected readonly features: Feature[] = [
    {
      title: 'SQL functions as an API',
      text: 'Define create_order in PostgreSQL. With authentication enabled, POST /api/rpc/create_order runs as the signed-in user.',
      icon: 'database',
      link: { label: 'Expose a function', href: docs('get-started/backend'), fragment: 'endpoints' },
    },
    {
      title: 'TypeScript client',
      text: 'Generate types from your database. When a function’s arguments or return type change, TypeScript shows you which calls need updating.',
      icon: 'braces',
      link: { label: 'Use the client', href: docs('get-started/client'), fragment: 'typed-functions' },
    },
    {
      title: 'OpenAPI',
      text: 'Unobase generates an OpenAPI spec from your SQL functions. In dev mode, try them in Swagger UI with your own session.',
      icon: 'book',
      link: { label: 'Explore the API', href: docs('database/openapi') },
    },
    {
      title: 'Authentication',
      text: 'Let users sign in with passwords, email codes, passkeys or social accounts. Require a second factor for sensitive roles.',
      icon: 'shield',
      link: { label: 'Set up sign-in', href: docs('auth/authentication') },
    },
    {
      title: 'File storage',
      text: 'Keep invoices private and serve product photos publicly. Store files on local disk or in an S3-compatible bucket.',
      icon: 'folder',
      link: { label: 'Configure storage', href: docs('features/storage') },
    },
    {
      title: 'Realtime',
      text: 'Notify a customer when an order ships. Send from SQL or from your backend, and open channels for a chat, a game or shared cursors.',
      icon: 'activity',
      link: { label: 'Send live updates', href: docs('features/realtime') },
    },
    {
      title: 'Background jobs',
      text: 'Queue work in PostgreSQL and run it in SQL or Node.js. Retry failed jobs automatically or schedule a nightly report.',
      icon: 'clock',
      link: { label: 'Queue a job', href: docs('features/jobs') },
    },
    {
      title: 'Email',
      text: 'Queue a receipt in the same transaction as the order. If the order rolls back, the email never goes out.',
      icon: 'mail',
      link: { label: 'Send email from SQL', href: docs('features/email') },
    },
    {
      title: 'Local development',
      text: 'Run npx unobase up to start PostgreSQL, storage and Mailpit in Docker. Inspect outgoing emails in your browser.',
      icon: 'terminal',
      link: { label: 'Start a project', href: docs('get-started/cli'), fragment: 'starting-a-project' },
    },
    {
      title: 'Migrations',
      text: 'Keep schema changes in Git. Flyway applies numbered migrations once and updates functions when their SQL files change.',
      icon: 'list',
      link: { label: 'Run migrations', href: docs('database/migrations') },
    },
    {
      title: 'Multiple environments',
      text: 'Share settings in unobase.yaml. Give staging its own database and sample data. Production skips all seed files.',
      icon: 'layers',
      link: { label: 'Configure environments', href: docs('get-started/configuration'), fragment: 'environments' },
    },
    {
      title: 'Admin routes',
      text: 'Find a user, grant a role, check a delivery error or retry a failed job, from admin pages of your own. An Angular example to copy.',
      icon: 'dashboard',
      link: { label: 'Build your admin pages', href: docs('features/admin'), fragment: 'the-pages' },
    },
  ];

  protected readonly guides = [
    { label: 'Hosted PostgreSQL', href: docs('deploy/hosted-postgres') },
    { label: 'Backend on Oracle Cloud', href: docs('deploy/backend-oracle-cloud') },
    { label: 'Frontend on Cloudflare', href: docs('deploy/frontend-cloudflare') },
    { label: 'Files on R2', href: docs('deploy/storage-r2') },
    { label: 'The mail server', href: docs('deploy/email-provider') },
  ];

  protected readonly frameworks = ['Hono', 'Express', 'Fastify', 'NestJS'];
}
