import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Meta } from '@angular/platform-browser';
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

import { CodePanel } from '../../layout/code-panel';
import { Logo } from '../../layout/logo';
import { docs, LINKS } from '../../links';

interface Feature {
  title: string;
  text: string;
  icon: 'database' | 'shield' | 'folder' | 'activity' | 'mail' | 'list' | 'braces' | 'dashboard' | 'terminal';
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
  protected readonly links = LINKS;

  constructor() {
    // index.html's, again after a doc page set its own.
    inject(Meta).updateTag({
      name: 'description',
      content:
        'Write your business logic as SQL functions and Unobase serves them as an API, with users, files, realtime, background jobs and email.',
    });
  }

  protected readonly features: Feature[] = [
    {
      title: 'SQL functions as an API',
      text: 'A function in your database is callable at POST /rpc/<name>, as the logged-in user, with row-level security deciding what they see.',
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
