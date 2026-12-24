import { Component, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { UnobaseError } from '@unobase/client';

import { Api, OrderLineTypeRow, ProductTypeRow, User } from './api';

const STATUSES = ['placed', 'shipped', 'delivered', 'cancelled'];

/**
 * The shop, one of the company's apps: its users log in on the company's login server (projects/accounts), and its
 * admins are those given the admin role in the shop there (docs/auth/login-server.md, "Roles per app").
 */
@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  private readonly client = inject(Api).client;
  private stopEvents: (() => void) | null = null;

  protected readonly statuses = STATUSES;
  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly notice = signal<string | null>(null);

  protected readonly products = signal<ProductTypeRow[]>([]);
  protected readonly orders = signal<OrderLineTypeRow[]>([]);
  /** Admins: every order. */
  protected readonly allOrders = signal<OrderLineTypeRow[]>([]);

  /** Admins: the new product's form. */
  protected readonly productName = signal('');
  protected readonly productPrice = signal('');
  protected readonly productPicture = signal<File | null>(null);

  async ngOnInit(): Promise<void> {
    // Logged out on the login server: the backend refuses the token at once (back-channel logout,
    // docs/auth/external-auth.md), and the client tells us.
    this.client.onLoggedOut(() => {
      this.stopEvents?.();
      this.user.set(null);
      this.notice.set(null);
      this.error.set('You were logged out.');
    });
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
    this.stopEvents?.();
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected picture(event: Event): void {
    this.productPicture.set((event.target as HTMLInputElement).files?.[0] ?? null);
  }

  protected isAdmin(): boolean {
    return this.user()?.roles.includes('admin') ?? false;
  }

  protected imageUrl(path: string | null): string {
    if (path === null) return '';
    return this.client.storage.publicUrl(path);
  }

  protected price(cents: number): string {
    return `${(cents / 100).toFixed(2)} €`;
  }

  protected async login(): Promise<void> {
    await this.client.external!.login();
  }

  protected async logout(): Promise<void> {
    await this.run(() => this.client.external!.logout());
  }

  protected async order(product: ProductTypeRow): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('place_order', { product_id: product.id, quantity: 1 });
      this.notice.set(`Ordered: ${product.name}. A confirmation email is on its way.`);
      await this.loadOrders();
    });
  }

  protected async addProduct(): Promise<void> {
    await this.run(async () => {
      const file = this.productPicture();
      const picture = file ? await this.client.storage.upload(file, { public: true }) : null;
      await this.client.rpc('create_product', {
        product_name: this.productName(),
        price_cents: Math.round(Number(this.productPrice()) * 100),
        image_file_id: picture?.id,
      });
      this.productName.set('');
      this.productPrice.set('');
      this.productPicture.set(null);
      this.products.set(await this.client.rpc('list_products'));
    });
  }

  protected async setStatus(order: OrderLineTypeRow, status: string): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('set_order_status', { order_id: order.id, status });
      await this.loadOrders();
    });
  }

  private async load(): Promise<void> {
    this.products.set(await this.client.rpc('list_products'));
    await this.loadOrders();
    // An admin changed an order's status: shown at once (docs/features/realtime.md).
    this.stopEvents?.();
    this.stopEvents = this.client.realtime.on('user', 'order_status', () => void this.run(() => this.loadOrders()));
  }

  private async loadOrders(): Promise<void> {
    this.orders.set(await this.client.rpc('my_orders'));
    if (this.isAdmin()) this.allOrders.set(await this.client.rpc('all_orders'));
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

  private async showError(e: unknown): Promise<void> {
    // A refused token: onLoggedOut (above) shows it.
    if (e instanceof UnobaseError && e.status === 401 && this.user() === null) return;
    this.error.set(e instanceof Error ? e.message : String(e));
  }
}
