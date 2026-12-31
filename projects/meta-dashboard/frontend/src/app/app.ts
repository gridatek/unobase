import { Component, signal } from '@angular/core';
import { ScAlert, ScAlertDescription, ScButton, ScLink } from '@semantic-components/ui';
import { SiCircleExclamationPointIcon } from '@semantic-icons/lucide-icons';
import type { User } from '@unobase/client';

import { client, type Project } from './client';

/**
 * The projects whose dashboards the user may open, one link per environment. Not logged in, the browser leaves at once
 * for the company's login server, and comes back: each dashboard then opens without asking. A login that didn't work
 * waits for a click: tried again by itself, it could go round forever.
 */
@Component({
  selector: 'app-root',
  imports: [ScAlert, ScAlertDescription, ScButton, ScLink, SiCircleExclamationPointIcon],
  template: `
    <main class="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-8">
      <header class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 class="me-auto text-2xl font-semibold tracking-tight">My projects</h1>
        @if (user(); as user) {
          <span class="truncate text-sm text-muted-foreground" data-testid="current-user">{{ user.email }}</span>
          <button scButton size="sm" variant="outline" (click)="logOut()">Log out</button>
        }
      </header>
      @if (problem()) {
        <div scAlert variant="destructive" role="alert">
          <svg siCircleExclamationPointIcon></svg>
          <div scAlertDescription>{{ problem() }}</div>
        </div>
        @if (user()) {
          <button scButton class="self-start" (click)="load()">Try again</button>
        } @else {
          <button scButton class="self-start" (click)="logIn()">Log in</button>
        }
      }
      <ul class="flex flex-col divide-y rounded-lg border empty:hidden">
        @for (project of projects(); track project.id) {
          <li class="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
            <div class="me-auto">
              <h2 class="font-medium">{{ project.name }}</h2>
              @if (project.own_login) {
                <p class="text-sm text-muted-foreground">Asks for its own login</p>
              }
            </div>
            <div class="flex flex-wrap gap-4 text-sm">
              @for (environment of project.environments; track environment.name) {
                <a scLink [href]="environment.url">
                  <span class="sr-only">{{ project.name }}&ngsp;</span>{{ environment.name }}
                </a>
              }
            </div>
          </li>
        }
      </ul>
      @if (projects()?.length === 0) {
        <p class="text-muted-foreground">No projects yet: an admin of this page gives them to you.</p>
      }
    </main>
  `,
})
export class App {
  protected readonly user = signal<User | null>(null);
  /** Undefined: not read yet. */
  protected readonly projects = signal<Project[] | undefined>(undefined);
  protected readonly problem = signal('');

  constructor() {
    // Logged out elsewhere, or someone else logged in, in another tab: the page starts again, for whoever is there.
    client.onLoggedOut(() => this.user() && location.reload());
    void this.start();
  }

  private async start(): Promise<void> {
    await this.run(async () => {
      const refused = await client.external.loginError();
      if (refused) throw new Error(refused.message);
      this.user.set(await client.external.user());
      if (this.user()) return this.load();
      // It gave a token, which the backend doesn't take, made for another app for example.
      if (client.token) throw new Error("The backend doesn't accept this login.");
      await client.external.login();
    });
  }

  protected async load(): Promise<void> {
    await this.run(async () => this.projects.set(await client.rpc('my_projects')));
  }

  protected async logIn(): Promise<void> {
    await this.run(() => client.external.login());
  }

  protected async logOut(): Promise<void> {
    await this.run(() => client.external.logout());
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    this.problem.set('');
    try {
      await work();
    } catch (e) {
      // What fetch throws when nothing answers.
      this.problem.set(e instanceof TypeError ? 'No connection to the server. Try again.' : (e as Error).message);
    }
  }
}
