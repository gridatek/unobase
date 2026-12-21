import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ScLink } from '@semantic-components/ui';
import {
  SiActivityIcon,
  SiArrowDownIcon,
  SiBracesIcon,
  SiDatabaseIcon,
  SiFolderOpenIcon,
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
  icon: 'database' | 'shield' | 'folder' | 'activity' | 'mail' | 'list' | 'braces' | 'dashboard' | 'terminal';
}

/** The packages' version, as the home page says it: 0.8 on npm, never a stale one (it is read at build time). */
export function onNpm(packages: string): string {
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
    SiBracesIcon,
    SiDatabaseIcon,
    SiFolderOpenIcon,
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
      text: 'A function in your database is callable at POST /rpc/<name>, as the logged-in user. It needs a login, unless it says it is public.',
      icon: 'database',
    },
    {
      title: 'Authentication',
      text: 'Email and password, social login, passkeys, codes by email, two-factor and roles; or an external login server.',
      icon: 'shield',
    },
    { title: 'Storage', text: 'Private and public files, on local disk or any S3-compatible storage.', icon: 'folder' },
    {
      title: 'Realtime',
      text: 'Events sent from SQL to the browser, and live channels with presence.',
      icon: 'activity',
    },
    {
      title: 'Background jobs and email',
      text: 'Enqueued from SQL in the same transaction, retried, scheduled; emails over SMTP.',
      icon: 'mail',
    },
    {
      title: 'Migrations',
      text: 'Your SQL files, numbered for you, applied with Flyway after the framework’s own.',
      icon: 'list',
    },
    {
      title: 'Typed client and OpenAPI',
      text: '@unobase/client for your frontend, TypeScript types generated from your database, Swagger UI in dev mode.',
      icon: 'braces',
    },
    {
      title: 'An admin app',
      text: 'Users and roles, jobs, emails and files of a project: npx unobase admin.',
      icon: 'dashboard',
    },
    {
      title: 'One command locally',
      text: 'unobase up starts PostgreSQL, storage and a mail catcher in Docker, then migrates.',
      icon: 'terminal',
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
