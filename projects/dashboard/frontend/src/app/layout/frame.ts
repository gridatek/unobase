import { Component, computed, inject } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import {
  ScButton,
  ScPresetManager,
  ScSidebar,
  ScSidebarContent,
  ScSidebarFooter,
  ScSidebarGroup,
  ScSidebarGroupContent,
  ScSidebarHeader,
  ScSidebarInset,
  ScSidebarMenu,
  ScSidebarMenuButton,
  ScSidebarMenuItem,
  ScSidebarProvider,
  ScSidebarTrigger,
  ScToaster,
} from '@semantic-components/ui';
import { SiLogOutIcon, SiMoonIcon, SiPanelLeftIcon, SiSunIcon } from '@semantic-icons/lucide-icons';

import { authClient, refusal, unobase } from '../clients';
import { environment } from '../environment';
import { environments, project } from '../environments';
import { Session } from '../session';

/** The admin's pages (admin/routes.ts), then everyone's. */
const ADMIN = [
  { url: '/', label: 'Overview' },
  { url: '/users', label: 'Users' },
  { url: '/jobs', label: 'Jobs' },
  { url: '/emails', label: 'Emails' },
  { url: '/files', label: 'Files' },
];
const TABLES = [{ url: '/tables', label: 'Tables' }];
const MINE = [{ url: '/account', label: 'My account' }];

/** The pages of a logged-in user: the sidebar, with the other environments and the pages they may open, and the page. */
@Component({
  selector: 'app-frame',
  imports: [
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    ScButton,
    ScSidebar,
    ScSidebarContent,
    ScSidebarFooter,
    ScSidebarGroup,
    ScSidebarGroupContent,
    ScSidebarHeader,
    ScSidebarInset,
    ScSidebarMenu,
    ScSidebarMenuButton,
    ScSidebarMenuItem,
    ScSidebarProvider,
    ScSidebarTrigger,
    SiLogOutIcon,
    SiMoonIcon,
    SiPanelLeftIcon,
    SiSunIcon,
  ],
  template: `
    <div scSidebarProvider class="min-h-[calc(100svh-2rem)]">
      <!-- Under the environment's bar. -->
      <aside
        scSidebar
        aria-label="Sidebar"
        class="*:data-[slot=sidebar-container]:top-8 *:data-[slot=sidebar-container]:h-[calc(100svh-2rem)]"
      >
        <div scSidebarHeader class="border-b">
          <p class="p-2 font-semibold">{{ project }}</p>
          @if (others.length) {
            <nav aria-label="Environments">
              <ul scSidebarMenu>
                @for (one of environments; track one.url) {
                  <li scSidebarMenuItem>
                    <a scSidebarMenuButton size="sm" [href]="there(one.url)" [active]="one === environment">
                      <span>{{ one.name }}</span>
                    </a>
                  </li>
                }
              </ul>
            </nav>
          }
        </div>
        <nav scSidebarContent aria-label="Main">
          <div scSidebarGroup>
            <div scSidebarGroupContent>
              <ul scSidebarMenu>
                @for (link of links(); track link.url) {
                  <li scSidebarMenuItem>
                    <a
                      scSidebarMenuButton
                      [routerLink]="link.url"
                      routerLinkActive
                      #page="routerLinkActive"
                      [routerLinkActiveOptions]="{ paths: link.url === '/' ? 'exact' : 'subset' }"
                      [active]="page.isActive"
                    >
                      <span>{{ link.label }}</span>
                    </a>
                  </li>
                }
              </ul>
            </div>
          </div>
        </nav>
        <div scSidebarFooter>
          <p class="truncate px-2 text-sm text-muted-foreground" data-testid="current-user">
            {{ session.user()?.email }}
          </p>
          <button scSidebarMenuButton (click)="logOut()">
            <svg siLogOutIcon></svg>
            <span>Log out</span>
          </button>
        </div>
      </aside>
      <main scSidebarInset class="min-w-0">
        <header class="flex h-14 items-center gap-2 border-b px-4">
          <button scSidebarTrigger>
            <svg siPanelLeftIcon></svg>
            <span class="sr-only">Sidebar</span>
          </button>
          @if (session.impersonated()) {
            <p class="text-sm">You act as {{ session.user()?.email }}, for an hour at most.</p>
            <button scButton size="sm" variant="outline" (click)="stopActing()">Back to my account</button>
          }
          <button
            scButton
            variant="ghost"
            size="icon"
            class="ms-auto"
            aria-label="Dark mode"
            [attr.aria-pressed]="presets.isDark()"
            (click)="presets.toggleMode()"
          >
            @if (presets.isDark()) {
              <svg siSunIcon></svg>
            } @else {
              <svg siMoonIcon></svg>
            }
          </button>
        </header>
        <div class="flex w-full max-w-6xl flex-col gap-6 p-4 md:p-6"><router-outlet class="hidden" /></div>
      </main>
    </div>
  `,
})
export class Frame {
  protected readonly session = inject(Session);
  protected readonly presets = inject(ScPresetManager);
  protected readonly links = computed(() => [
    ...(this.session.isAdmin() ? ADMIN : []),
    ...(this.session.readsTables() ? TABLES : []),
    // In external mode, the login server has it.
    ...(unobase.external ? [] : MINE),
  ]);
  protected readonly project = project;
  protected readonly environment = environment;
  protected readonly environments = environments;
  protected readonly others = environments.filter((one) => one !== environment);
  private readonly router = inject(Router);
  private readonly toaster = inject(ScToaster);

  /** The page shown, in another environment: its own login, and its own admins. */
  protected there(url: string): string {
    return new URL(this.router.lastSuccessfulNavigation()?.finalUrl?.toString() ?? '', url).href;
  }

  protected async logOut(): Promise<void> {
    const problem = await this.session.logOut();
    if (problem) this.toaster.show({ variant: 'error', title: problem });
    else if (!unobase.external) await this.router.navigateByUrl('/login');
  }

  protected async stopActing(): Promise<void> {
    const problem = refusal(await authClient.admin.stopImpersonating());
    if (problem) {
      this.toaster.show({ variant: 'error', title: problem });
      return;
    }
    await this.session.load();
    // Read again if it is the page shown: until now, it was this user's.
    await this.router.navigateByUrl('/users', { onSameUrlNavigation: 'reload' });
  }
}
