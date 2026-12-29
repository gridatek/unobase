import { Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { Channel, ChannelMember, UnobaseError } from '@unobase/client';

import { Api, Message, Ticket, User } from './api';

/** What each page shows the others in a ticket's channel (docs/features/realtime.md, "Who is there"). */
interface HereState {
  agent: boolean;
}

/** How long "typing…" stays after the last keystroke heard, and how often one is sent. */
const TYPING_MS = 3000;

/**
 * The helpdesk, one of the company's apps: its users log in on the company's login server (projects/accounts), and it
 * gives its own roles: its agents (docs/auth/login-server.md, "Roles").
 *
 * Live: a new message shows at once on the ticket's open pages (sent from SQL), and the ticket's channel says
 * who is there and who is typing (docs/features/realtime.md, WebSocket). Logged out on the login server, the backend closes the
 * page's connection at once (back-channel logout): the others see this page leave.
 */
@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  private readonly client = inject(Api).client;
  /** The open ticket's channel, and the agents' one. */
  private channel: Channel | null = null;
  private agents: Channel | null = null;
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTypingSent = 0;

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);

  protected readonly myTickets = signal<Ticket[]>([]);
  /** Agents: every ticket. */
  protected readonly allTickets = signal<Ticket[]>([]);

  /** The open ticket, its messages, and who else is on it right now. */
  protected readonly ticket = signal<Ticket | null>(null);
  protected readonly messages = signal<Message[]>([]);
  protected readonly others = signal<ChannelMember<HereState>[]>([]);
  protected readonly typing = signal(false);

  protected readonly subject = signal('');
  protected readonly body = signal('');
  protected readonly drafts = signal<Record<string, string>>({});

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
      const refused = await this.client.external.loginError();
      if (refused) this.error.set(refused.message);
      const user = await this.client.external.user();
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
    await this.run(() => this.client.external.login());
  }

  protected async logout(): Promise<void> {
    await this.run(async () => {
      this.stopAll();
      await this.client.external.logout();
    });
  }

  protected async openTicket(): Promise<void> {
    await this.run(async () => {
      const subject = this.subject();
      const body = this.body();
      const ticket = await this.client.rpc('open_ticket', { subject, body });
      if (this.subject() === subject && this.body() === body) {
        this.subject.set('');
        this.body.set('');
      }
      await this.loadTickets();
      await this.show(ticket);
    });
  }

  protected async show(ticket: Ticket): Promise<void> {
    await this.run(async () => {
      this.closeTicketView();
      this.ticket.set(ticket);
      const channel = this.join(`ticket:${ticket.id}`);
      this.channel = channel;
      // A new message, the ticket closed. Read again through rpc, which answers only what I may see; and once in the
      // channel, for what came meanwhile.
      const loadMessages = () => void this.run(() => this.loadMessages());
      channel.on('messages', loadMessages);
      channel.on('tickets', () => void this.run(() => this.reloadTicket()));
      channel.onJoined(loadMessages);
      // Not saved: who is here, who is typing.
      channel.track({ agent: this.isAgent() } satisfies HereState);
      channel.onMembers<HereState>((members) => this.others.set(members.filter((m) => m.user !== this.user()?.id)));
      channel.on('typing', () => {
        this.typing.set(true);
        if (this.typingTimer) clearTimeout(this.typingTimer);
        this.typingTimer = setTimeout(() => this.typing.set(false), TYPING_MS);
      });
      await this.loadMessages();
    });
  }

  protected async back(): Promise<void> {
    this.closeTicketView();
    await this.run(() => this.loadTickets());
  }

  protected typed(id: string, text: string): void {
    this.drafts.update((drafts) => ({ ...drafts, [id]: text }));
    const now = Date.now();
    if (now - this.lastTypingSent > TYPING_MS / 2) {
      this.lastTypingSent = now;
      this.channel?.send('typing');
    }
  }

  protected readonly sending = signal(false);

  /** A ticket message is user text. Only turn our own temporary download paths into links. */
  protected attachment(body: string): { text: string; href: string } | null {
    const link = /(?:^|\n)Download within 15 minutes: (\S+)$/.exec(body);
    if (!link) return null;
    const prefix = new URL(this.client.backendUrl + '/api/storage/shared/', location.origin).href;
    const href = link[1]!;
    if (!href.startsWith(prefix) || !/^[0-9a-f-]{36}$/.test(href.slice(prefix.length))) return null;
    return { text: body.slice(0, link.index), href };
  }

  protected async reply(input: HTMLInputElement): Promise<void> {
    const ticket = this.ticket();
    if (!ticket) return;
    if (this.sending()) return;
    this.sending.set(true);
    await this.run(async () => {
      const body = this.drafts()[ticket.id] ?? '';
      const file = input.files?.[0];
      let message = body;
      if (file) {
        const attachment = await this.client.storage.upload(file, { bucket: 'attachments' });
        const link = await this.client.storage.temporaryUrl(attachment.id);
        message = `${body}\nDownload within 15 minutes: ${new URL(link, location.origin)}`.trim();
      }
      await this.client.rpc('reply', { ticket_id: ticket.id, body: message });
      if (this.ticket()?.id === ticket.id) input.value = '';
      if (this.drafts()[ticket.id] === body) {
        const { [ticket.id]: sent, ...remaining } = this.drafts();
        this.drafts.set(remaining);
      }
      if (this.ticket()?.id === ticket.id) await this.loadMessages();
    }).finally(() => this.sending.set(false));
  }

  protected async closeTicket(): Promise<void> {
    const ticket = this.ticket();
    if (!ticket) return;
    await this.run(async () => {
      const closed = await this.client.rpc('close_ticket', { ticket_id: ticket.id });
      if (this.ticket()?.id === ticket.id) this.ticket.set(closed);
      await this.loadTickets();
    });
  }

  private async load(): Promise<void> {
    await this.loadTickets();
    if (this.isAgent()) {
      // A ticket opened or updated: the agents' list, at once.
      this.agents?.leave();
      this.agents = this.join('agents');
      this.agents.on('*', () => void this.run(() => this.loadTickets()));
    }
  }

  /** The channel's connection ends with the session (logged out here, or on the login server): a 401. */
  private join(name: string): Channel {
    const channel = this.client.channel(name);
    channel.onError((e) => void this.showError(e));
    return channel;
  }

  private async loadTickets(): Promise<void> {
    this.myTickets.set(await this.client.rpc('my_tickets'));
    if (this.isAgent()) this.allTickets.set(await this.client.rpc('all_tickets'));
  }

  private async loadMessages(): Promise<void> {
    const ticket = this.ticket();
    if (!ticket) return;
    const messages = await this.client.rpc('ticket_messages', { ticket_id: ticket.id });
    if (this.ticket()?.id === ticket.id) this.messages.set(messages);
  }

  private async reloadTicket(): Promise<void> {
    const id = this.ticket()?.id;
    await this.loadTickets();
    const found = [...this.myTickets(), ...this.allTickets()].find((t) => t.id === id);
    if (found && this.ticket()?.id === id) this.ticket.set(found);
  }

  private closeTicketView(): void {
    this.channel?.leave();
    this.channel = null;
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.lastTypingSent = 0;
    this.others.set([]);
    this.typing.set(false);
    this.ticket.set(null);
    this.messages.set([]);
  }

  private stopAll(): void {
    this.closeTicketView();
    this.drafts.set({});
    this.agents?.leave();
    this.agents = null;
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
      // The connection closed (4401) without a call: ask who is logged in.
      if ((await this.client.external.user().catch(() => this.user())) === null) {
        this.loggedOut();
        return;
      }
    }
    this.error.set(e instanceof Error ? e.message : String(e));
  }
}
