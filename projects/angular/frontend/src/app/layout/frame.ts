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
  ScSidebarGroupLabel,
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

import { authClient, refusal } from '../clients';
import { Session } from '../session';

/** The app's pages, then the admin's (admin/routes.ts). */
const PAGES = {
  label: 'Mine',
  links: [
    { url: '/', label: 'Notes' },
    { url: '/files', label: 'Files' },
    { url: '/settings', label: 'Settings' },
  ],
};
const ADMIN = {
  label: 'Admin',
  links: [
    { url: '/admin', label: 'Overview' },
    { url: '/admin/users', label: 'Users' },
    { url: '/admin/jobs', label: 'Jobs' },
    { url: '/admin/emails', label: 'Emails' },
    { url: '/admin/files', label: 'All files' },
  ],
};

/** The pages of a logged-in user: the sidebar, with the admin's part for an admin, and the page. */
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
    ScSidebarGroupLabel,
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
    <div scSidebarProvider class="min-h-svh">
      <aside scSidebar aria-label="Sidebar">
        <div scSidebarHeader class="p-4 font-semibold">Unobase with Angular</div>
        <nav scSidebarContent aria-label="Main">
          @for (group of groups(); track group.label) {
            <div scSidebarGroup>
              <div scSidebarGroupLabel>{{ group.label }}</div>
              <div scSidebarGroupContent>
                <ul scSidebarMenu>
                  @for (link of group.links; track link.url) {
                    <li scSidebarMenuItem>
                      <a
                        scSidebarMenuButton
                        [routerLink]="link.url"
                        routerLinkActive
                        #page="routerLinkActive"
                        [routerLinkActiveOptions]="{ paths: 'exact' }"
                        [active]="page.isActive"
                      >
                        <span>{{ link.label }}</span>
                      </a>
                    </li>
                  }
                </ul>
              </div>
            </div>
          }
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
  protected readonly groups = computed(() => (this.session.isAdmin() ? [PAGES, ADMIN] : [PAGES]));
  private readonly router = inject(Router);
  private readonly toaster = inject(ScToaster);

  protected async logOut(): Promise<void> {
    const problem = await this.session.logOut();
    if (problem) this.toaster.show({ variant: 'error', title: problem });
    else await this.router.navigateByUrl('/login');
  }

  protected async stopActing(): Promise<void> {
    const problem = refusal(await authClient.admin.stopImpersonating());
    if (problem) {
      this.toaster.show({ variant: 'error', title: problem });
      return;
    }
    await this.session.load();
    await this.router.navigateByUrl('/admin/users');
  }
}
