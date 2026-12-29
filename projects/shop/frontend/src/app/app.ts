import { Component, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { type Channel, UnobaseError } from '@unobase/client';

import { Api, OrderLine, Product, User } from './api';

const STATUSES = ['placed', 'shipped', 'delivered', 'cancelled'];

/**
 * The shop, one of the company's apps: its users log in on the company's login server (projects/accounts), and it
 * gives its own roles: its admins (docs/auth/login-server.md, "Roles").
 */
@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  private readonly client = inject(Api).client;
  private mine: Channel | null = null;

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

  async ngOnInit(): Promise<void> {
    // Logged out on the login server: the backend refuses the token at once (back-channel logout,
    // docs/auth/external-auth.md), and the client tells us.
    this.client.onLoggedOut(() => {
      this.mine?.leave();
      this.user.set(null);
      this.notice.set(null);
      this.error.set('You were logged out.');
    });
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
    this.mine?.leave();
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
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
    await this.run(() => this.client.external.login());
  }

  protected async logout(): Promise<void> {
    await this.run(() => this.client.external.logout());
  }

  protected async order(product: Product): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('place_order', { product_id: product.id, quantity: 1 });
      this.notice.set(`Ordered: ${product.name}. A confirmation email is on its way.`);
      await this.loadOrders();
    });
  }

  private async uploadPictures(files: File[], existing = 0): Promise<string[]> {
    if (files.length + existing > 8) throw new Error('Choose up to eight pictures per product.');
    const ids: string[] = [];
    for (const file of files) {
      ids.push((await this.client.storage.upload(file, { bucket: 'products' })).id);
    }
    return ids;
  }

  protected async editPictures(product: Product, ids: string[], input?: HTMLInputElement): Promise<void> {
    await this.run(async () => {
      const files = Array.from(input?.files ?? []);
      const added = await this.uploadPictures(files, ids.length);
      await this.client.rpc('set_product_images', {
        product_id: product.id, previous_ids: product.image_ids, image_ids: [...ids, ...added],
      });
      if (input && input.files?.[0] === files[0]) input.value = '';
      this.products.set(await this.client.rpc('list_products'));
    });
  }

  protected movePicture(product: Product, index: number, to: number): Promise<void> {
    const ids = [...product.image_ids];
    const [moved] = ids.splice(index, 1);
    if (to >= 0) ids.splice(to, 0, moved!);
    return this.editPictures(product, ids);
  }

  protected async addProduct(input: HTMLInputElement): Promise<void> {
    await this.run(async () => {
      const name = this.productName();
      const price = this.productPrice();
      const files = Array.from(input.files ?? []);
      const images = await this.uploadPictures(files);
      await this.client.rpc('create_product', {
        product_name: name,
        price_cents: Math.round(Number(price) * 100),
        image_ids: images,
      });
      if (this.productName() === name) this.productName.set('');
      if (this.productPrice() === price) this.productPrice.set('');
      if (input.files?.[0] === files[0]) input.value = '';
      this.products.set(await this.client.rpc('list_products'));
    });
  }

  protected async setStatus(order: OrderLine, status: string): Promise<void> {
    await this.run(async () => {
      await this.client.rpc('set_order_status', { order_id: order.id, status });
      await this.loadOrders();
    });
  }

  private async load(): Promise<void> {
    this.products.set(await this.client.rpc('list_products'));
    await this.loadOrders();
    // An admin changed an order's status: shown at once (docs/features/realtime.md).
    this.mine?.leave();
    this.mine = this.client.channel('user');
    this.mine.on('order_status', () => void this.run(() => this.loadOrders()));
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
