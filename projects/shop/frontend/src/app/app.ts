import { Component, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { UnobaseError } from '@unobase/client';

import { Api, OrderLine, Product, User } from './api';

const STATUSES = ['placed', 'shipped', 'delivered', 'cancelled'];

/**
 * The shop, one of the company's apps: its users log in on the company's login server (projects/accounts), and its
 * admins are those given the admin role in the shop there (docs/login-server.md, "Roles per app").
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

  protected readonly products = signal<Product[]>([]);
  protected readonly orders = signal<OrderLine[]>([]);
  /** Admins: every order. */
  protected readonly allOrders = signal<OrderLine[]>([]);

  /** Admins: the new product's form. */
  protected readonly productName = signal('');
  protected readonly productPrice = signal('');
  protected readonly productPicture = signal<File | null>(null);

  async ngOnInit(): Promise<void> {
    try {
      // Back from the login server without logging in (the user refused, for example).
      const refused = await this.client.auth.loginError();
      if (refused) this.error.set(refused.message);
      const user = await this.client.auth.me();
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

  protected price(cents: number | null): string {
    return `${((cents ?? 0) / 100).toFixed(2)} €`;
  }

  protected async login(): Promise<void> {
    await this.client.auth.login();
  }

  protected async logout(): Promise<void> {
    await this.run(() => this.client.auth.logout());
  }

  protected async order(product: Product): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('place_order', { product_id: product.id!, quantity: 1 });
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

  protected async setStatus(order: OrderLine, status: string): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('set_order_status', { order_id: order.id!, status });
      await this.loadOrders();
    });
  }

  private async load(): Promise<void> {
    this.products.set(await this.client.rpc('list_products'));
    await this.loadOrders();
    // An admin changed an order's status: shown at once (docs/realtime.md).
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
    // Refused: logged out on the login server (back-channel logout, docs/external-auth.md)? The backend runs a request
    // with an ended session's token as anonymous, so the function's own error comes back (docs/limits.md).
    if (e instanceof UnobaseError && (e.status === 401 || e.status === 403) && this.user()) {
      const user = await this.client.auth.me().catch(() => this.user());
      if (user === null) {
        this.stopEvents?.();
        this.user.set(null);
        this.error.set('You were logged out.');
        return;
      }
    }
    this.error.set(e instanceof Error ? e.message : String(e));
  }
}
