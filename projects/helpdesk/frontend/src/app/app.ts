import { Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { LiveChannel, PresenceMember, UnobaseError } from '@unobase/client';

import { Api, MessageTypeRow, TicketTypeRow, User } from './api';

/** What each page tells the others in a ticket's live channel (docs/features/realtime.md, "Presence"). */
interface HereState {
  agent: boolean;
}

/** How long "typing…" stays after the last keystroke heard, and how often one is sent. */
const TYPING_MS = 3000;

/**
 * The helpdesk, one of the company's apps: its users log in on the company's login server (projects/accounts), and its
 * agents are those given the agent role in the helpdesk there (docs/auth/login-server.md, "Roles per app").
 *
 * Live: a new message shows at once on the ticket's open pages (an event from SQL), and the ticket's live channel says
 * who is there and who is typing (docs/features/realtime.md, WebSocket). Logged out on the login server, the backend closes the
 * page's live connection at once (back-channel logout): the others see this page leave.
 */
@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  private readonly client = inject(Api).client;
  private stopAgentEvents: (() => void) | null = null;
  private stopTicketEvents: (() => void) | null = null;
  private stopRealtimeErrors: (() => void) | null = null;
  private live: LiveChannel | null = null;
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTypingSent = 0;

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);

  protected readonly myTickets = signal<TicketTypeRow[]>([]);
  /** Agents: every ticket. */
  protected readonly allTickets = signal<TicketTypeRow[]>([]);

  /** The open ticket, its messages, and who else is on it right now. */
  protected readonly ticket = signal<TicketTypeRow | null>(null);
  protected readonly messages = signal<MessageTypeRow[]>([]);
  protected readonly others = signal<PresenceMember<HereState>[]>([]);
  protected readonly typing = signal(false);

  protected readonly subject = signal('');
  protected readonly body = signal('');
  protected readonly replyBody = signal('');

  /** "an agent", "the customer": who else has the ticket open. */
  protected readonly here = computed(() => {
    const labels = new Set(this.others().map((m) => (m.state?.agent ? 'an agent' : 'the customer')));
    return [...labels].sort().join(', ');
  });

  async ngOnInit(): Promise<void> {
    // A call refused with 401: the session ended (logged out on the login server, back-channel logout).
    this.client.onLoggedOut(() => this.loggedOut());
    try {
      // Back from the login server without logging in (the user refused, for example).
      const refused = await this.client.external!.loginError();
      if (refused) this.error.set(refused.message);
      const user = await this.client.external!.user();
      this.user.set(user);
      if (user) await this.load();
    } catch (e) {
      await this.showError(e);
    } finally {
      this.loading.set(false);
    }
  }

  ngOnDestroy(): void {
    this.stopAll();
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected isAgent(): boolean {
    return this.user()?.roles.includes('agent') ?? false;
  }

  protected async login(): Promise<void> {
    await this.client.external!.login();
  }

  protected async logout(): Promise<void> {
    await this.run(async () => {
      this.stopAll();
      await this.client.external!.logout();
    });
  }

  protected async openTicket(): Promise<void> {
    await this.run(async () => {
      const ticket = await this.client.rpc('open_ticket', { subject: this.subject(), body: this.body() });
      this.subject.set('');
      this.body.set('');
      await this.loadTickets();
      await this.show(ticket);
    });
  }

  protected async show(ticket: TicketTypeRow): Promise<void> {
    await this.run(async () => {
      this.closeTicketView();
      this.ticket.set(ticket);
      const channel = `ticket:${ticket.id}`;
      await this.loadMessages();
      // Stored: a new message, the ticket closed. Re-read through rpc, which answers only what I may see.
      const stopMessage = this.client.realtime.on(channel, 'message', () => void this.run(() => this.loadMessages()));
      const stopClosed = this.client.realtime.on(channel, 'closed', () => void this.run(() => this.reloadTicket()));
      this.stopTicketEvents = () => {
        stopMessage();
        stopClosed();
      };
      // Not stored: who is here, who is typing.
      const live = this.client.realtime.channel(channel);
      this.live = live;
      live.track({ agent: this.isAgent() } satisfies HereState);
      live.onPresence<HereState>((members) => {
        const mine = this.client.realtime.connectionId;
        this.others.set(members.filter((m) => m.key !== mine && m.user !== this.user()?.id));
      });
      live.on('typing', () => {
        this.typing.set(true);
        if (this.typingTimer) clearTimeout(this.typingTimer);
        this.typingTimer = setTimeout(() => this.typing.set(false), TYPING_MS);
      });
      live.onError((e) => this.error.set(e.message));
    });
  }

  protected async back(): Promise<void> {
    this.closeTicketView();
    await this.run(() => this.loadTickets());
  }

  protected typed(text: string): void {
    this.replyBody.set(text);
    const now = Date.now();
    if (now - this.lastTypingSent > TYPING_MS / 2) {
      this.lastTypingSent = now;
      this.live?.broadcast('typing');
    }
  }

  protected async reply(): Promise<void> {
    const ticket = this.ticket();
    if (!ticket) return;
    await this.run(async () => {
      await this.client.rpc('reply', { ticket_id: ticket.id, body: this.replyBody() });
      this.replyBody.set('');
      await this.loadMessages();
    });
  }

  protected async closeTicket(): Promise<void> {
    const ticket = this.ticket();
    if (!ticket) return;
    await this.run(async () => {
      this.ticket.set(await this.client.rpc('close_ticket', { ticket_id: ticket.id }));
      await this.loadTickets();
    });
  }

  private async load(): Promise<void> {
    await this.loadTickets();
    // The live connections end with the session (logged out here, or on the login server): 401.
    this.stopRealtimeErrors?.();
    this.stopRealtimeErrors = this.client.realtime.onError((e) => void this.showError(e));
    if (this.isAgent()) {
      // A ticket opened or updated: the agents' list, at once.
      this.stopAgentEvents?.();
      this.stopAgentEvents = this.client.realtime.on('agents', '*', () => void this.run(() => this.loadTickets()));
    }
  }

  private async loadTickets(): Promise<void> {
    this.myTickets.set(await this.client.rpc('my_tickets'));
    if (this.isAgent()) this.allTickets.set(await this.client.rpc('all_tickets'));
  }

  private async loadMessages(): Promise<void> {
    const ticket = this.ticket();
    if (ticket) this.messages.set(await this.client.rpc('ticket_messages', { ticket_id: ticket.id }));
  }

  private async reloadTicket(): Promise<void> {
    const id = this.ticket()?.id;
    await this.loadTickets();
    const found = [...this.myTickets(), ...this.allTickets()].find((t) => t.id === id);
    if (found) this.ticket.set(found);
  }

  private closeTicketView(): void {
    this.stopTicketEvents?.();
    this.stopTicketEvents = null;
    this.live?.leave();
    this.live = null;
    this.others.set([]);
    this.typing.set(false);
    this.ticket.set(null);
    this.messages.set([]);
  }

  private stopAll(): void {
    this.closeTicketView();
    this.stopAgentEvents?.();
    this.stopAgentEvents = null;
    this.stopRealtimeErrors?.();
    this.stopRealtimeErrors = null;
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    this.error.set(null);
    this.notice.set(null);
    try {
      await work();
    } catch (e) {
      await this.showError(e);
    }
  }

  private loggedOut(): void {
    this.stopAll();
    this.user.set(null);
    this.notice.set(null);
    this.error.set('You were logged out.');
  }

  private async showError(e: unknown): Promise<void> {
    if (e instanceof UnobaseError && e.status === 401) {
      // A refused call: onLoggedOut (above) shows it.
      if (this.user() === null) return;
      // The live connection closed (4401) without a call: ask who is logged in.
      if ((await this.client.external!.user().catch(() => this.user())) === null) {
        this.loggedOut();
        return;
      }
    }
    this.error.set(e instanceof Error ? e.message : String(e));
  }
}
