import { Component, inject, isDevMode, OnInit, signal } from '@angular/core';
import type { LiveChannel, LoginResult } from '@unobase/client';
import { toDataURL } from 'qrcode';

import {
  Api,
  EXTERNAL_AUTH,
  LoginMethod,
  Passkey,
  ProfileTypeRow,
  ProjectRow,
  StoredFile,
  User,
  UserSession,
} from './api';

/** What admin_overview returns (a jsonb, so its type isn't generated). */
interface AdminOverview {
  users: number;
  projects: number;
}

/** The messages for the errors a provider login comes back with (`?error=<code>`, docs/auth/social-login.md). */
const LOGIN_ERRORS: Record<string, string> = {
  access_denied: 'Login cancelled.',
  account_not_linked:
    'An account already uses this email address. Log in with your password, then link this provider under "Ways to log in".',
  email_not_found: 'The provider gave no email address: an account needs one.',
  account_already_linked_to_different_user:
    'This provider account is already linked to another user.',
  email_does_not_match: "The provider account's email address isn't yours.",
};

/** A lobby message: a live broadcast, not stored. */
interface LobbyMessage {
  name: string;
  text: string;
}

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  private readonly client = inject(Api).client;

  /** External mode (docs/auth/external-auth.md): users log in at the login server (Keycloak); no forms here. */
  protected readonly externalAuth = inject(EXTERNAL_AUTH);

  /** A development build (nx run demo-frontend:serve), where the backend runs in dev mode and serves /docs. */
  protected readonly devMode = isDevMode();

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  /** A message for the user that isn't an error ("we sent you an email"). */
  protected readonly notice = signal<string | null>(null);
  /** The token of the password reset email's link, while its page (/reset-password) is open. */
  protected readonly resetToken = signal<string | null>(null);

  /** The ways to log in the backend offers (GET /auth/providers): the password form and a button per provider. */
  protected readonly passwordLogin = signal(true);
  protected readonly providers = signal<{ id: string; name: string }[]>([]);
  /** The logged-in user's ways to log in: the password (`credential`) and the linked providers. */
  protected readonly loginMethods = signal<LoginMethod[]>([]);

  /** Login with a code sent by email is on (docs/auth/passwordless.md). */
  protected readonly emailLoginOn = signal(false);
  /** Passkeys are on, and this browser can use them (docs/auth/passwordless.md). */
  protected readonly passkeysOn = signal(false);
  /** The logged-in user's passkeys. */
  protected readonly passkeys = signal<Passkey[]>([]);
  /** The address a login code was sent to: the code form is shown. */
  protected readonly codeSentTo = signal<string | null>(null);
  protected readonly code = signal('');

  /** Two-factor authentication is on (docs/auth/two-factor.md). */
  protected readonly twoFactorOn = signal(false);
  /** A login waiting for its code: the ticket of the two-factor challenge. */
  protected readonly twoFactorTicket = signal<string | null>(null);
  /** The code typed for the second step (or to turn two-factor off). */
  protected readonly twoFactorCode = signal('');
  /** The second step with a recovery code instead of the authenticator app. */
  protected readonly useRecoveryCode = signal(false);
  /** Setting it up: the QR code of the new secret, and the secret to type by hand. */
  protected readonly twoFactorSetup = signal<{
    qrCode: string;
    secret: string;
  } | null>(null);
  /** The recovery codes, shown once after turning it on (or making new ones). */
  protected readonly recoveryCodes = signal<string[]>([]);

  protected readonly email = signal('');
  protected readonly password = signal('');

  /** Where I am logged in (docs/auth/account.md). */
  protected readonly sessions = signal<UserSession[]>([]);
  protected readonly newEmail = signal('');
  protected readonly newPassword = signal('');

  /** My profile picture's URL: read by the browser straight from the storage (docs/features/storage.md). */
  protected readonly avatarUrl = signal<string | null>(null);

  /** Admins only: figures about the whole app (the admin_overview SQL function). */
  protected readonly adminOverview = signal<AdminOverview | null>(null);

  protected readonly projects = signal<ProjectRow[]>([]);
  protected readonly newProject = signal('');
  protected readonly files = signal<StoredFile[]>([]);

  protected readonly lobby = signal<LobbyMessage[]>([]);
  protected readonly lobbyMessage = signal('');
  /** Who is in the lobby now (presence), by email. */
  protected readonly lobbyHere = signal<string[]>([]);

  private listening = false;
  private lobbyChannel: LiveChannel | null = null;

  async ngOnInit(): Promise<void> {
    // Back from a provider with an error (/login?error=…): shown once loaded, the address bar goes back to /.
    const loginError = this.loginError();
    await this.run(async () => {
      if (this.externalAuth) {
        // Back from the login server, or a tab already logged in: the client has the token.
        const user = await this.client.auth.me();
        this.user.set(user);
        if (user) {
          this.listen();
          this.lobbyChannel?.track({ name: user.email });
          await this.loadData();
        }
        return;
      }
      const [user, ways] = await Promise.all([
        this.client.auth.me(),
        this.client.auth.providers(),
      ]);
      this.passwordLogin.set(ways.password);
      this.emailLoginOn.set(ways.emailLogin);
      this.passkeysOn.set(ways.passkeys && this.client.auth.passkeys.supported);
      this.twoFactorOn.set(ways.twoFactor);
      this.providers.set(ways.providers);
      this.user.set(user);
      if (user) {
        this.listen();
        this.lobbyChannel?.track({ name: user.email });
        await this.loadData();
      }
    });
    // After the user: confirming the address updates the banner of a logged-in user.
    await this.run(() => this.openEmailLink());
    if (loginError) this.error.set(loginError);
    this.loading.set(false);
  }

  /** Email login (docs/auth/passwordless.md): a code by email; the form for it is shown. */
  protected sendLoginCode(): Promise<void> {
    return this.run(async () => {
      const email = this.email().trim();
      await this.client.auth.emailLogin(email);
      this.codeSentTo.set(email);
      this.code.set('');
      this.notice.set(
        `We sent a login code to ${email}: type it below, or open the link in the email.`,
      );
    });
  }

  protected verifyLoginCode(): Promise<void> {
    return this.run(async () => {
      const result = await this.client.auth.verifyEmailLogin({
        email: this.codeSentTo()!,
        code: this.code().trim(),
      });
      this.codeSentTo.set(null);
      this.code.set('');
      await this.loggedIn(result);
    });
  }

  /** External mode: to the login server's page, and back logged in (or straight back, when another app logged in). */
  protected loginExternal(): Promise<void> {
    return this.run(() => this.client.auth.login());
  }

  /** Logs in with a provider (docs/auth/social-login.md): the page leaves for the provider's, and comes back logged in. */
  protected loginWith(provider: string): void {
    this.client.auth.loginWith(provider);
  }

  /** Adds a provider to the logged-in user: the page leaves for the provider's, and comes back here, linked. */
  protected link(provider: string): Promise<void> {
    return this.run(async () => {
      await this.client.auth.link(provider, { redirect: '/' });
    });
  }

  /** Logs in with a passkey: the browser or the device asks which one, and for Face ID, a fingerprint or the PIN. */
  protected loginWithPasskey(): Promise<void> {
    return this.run(async () => {
      const session = await this.client.auth.passkeys.login();
      this.user.set(session.user);
      await this.afterLogin();
    });
  }

  protected addPasskey(): Promise<void> {
    return this.run(async () => {
      const added = await this.client.auth.passkeys.add();
      await this.loadPasskeys();
      this.notice.set(`Passkey "${added.name}" added: you can log in with it.`);
    });
  }

  protected renamePasskey(passkey: Passkey, name: string): Promise<void> {
    return this.run(async () => {
      await this.client.auth.passkeys.rename(passkey.id, name);
      await this.loadPasskeys();
    });
  }

  protected removePasskey(passkey: Passkey): Promise<void> {
    return this.run(async () => {
      await this.client.auth.passkeys.remove(passkey.id);
      await this.loadPasskeys();
    });
  }

  protected unlink(method: LoginMethod): Promise<void> {
    return this.run(async () => {
      await this.client.auth.unlink(method.id);
      await this.loadLoginMethods();
    });
  }

  /** The label of a way to log in: the password, or the provider's name. */
  protected methodName(provider: string): string {
    if (provider === 'credential') return 'Password';
    return this.providers().find((p) => p.id === provider)?.name ?? provider;
  }

  /** The logged-in user has a password (`credential`), as a way to log in. */
  protected loginMethodsHavePassword(): boolean {
    return this.loginMethods().some((m) => m.provider === 'credential');
  }

  /** The providers that are on and not linked yet to the logged-in user. */
  protected linkable(): { id: string; name: string }[] {
    const linked = new Set(this.loginMethods().map((m) => m.provider));
    return this.providers().filter((p) => !linked.has(p.id));
  }

  private loginError(): string | null {
    const code = new URLSearchParams(location.search).get('error');
    if (!code) return null;
    history.replaceState(null, '', '/');
    return LOGIN_ERRORS[code] ?? `Login failed (${code}).`;
  }

  protected signup(): Promise<void> {
    return this.run(async () => {
      const signup = await this.client.auth.signup(
        this.email(),
        this.password(),
      );
      if (signup.token === undefined) {
        // The backend requires a confirmed address before the first login (auth.require-verified-email).
        this.notice.set(
          'Account created: open the link we sent you by email, then log in.',
        );
        return;
      }
      this.user.set(signup.user);
      await this.afterLogin();
    });
  }

  protected forgotPassword(): Promise<void> {
    return this.run(async () => {
      await this.client.auth.forgotPassword(this.email());
      this.notice.set(
        'If an account has this address, we sent it a link to choose a new password.',
      );
    });
  }

  protected resetPassword(): Promise<void> {
    return this.run(async () => {
      await this.client.auth.resetPassword(this.resetToken()!, this.password());
      this.resetToken.set(null);
      this.password.set('');
      this.notice.set('Your password is changed: log in with it.');
    });
  }

  protected resendVerification(): Promise<void> {
    return this.run(async () => {
      await this.client.auth.resendVerification();
      this.notice.set('We sent you a new link.');
    });
  }

  /**
   * The pages the links in emails open (docs/auth/authentication.md, docs/auth/passwordless.md): /verify-email?token=… confirms
   * the address at once; /reset-password?token=… shows the new password form; /email-login?email=…&code=… logs in
   * (a page that posts the code, not a link that logs in by itself: mail scanners open links). The address bar goes
   * back to / after.
   */
  private async openEmailLink(): Promise<void> {
    const params = new URLSearchParams(location.search);
    const page = location.pathname;
    const email = params.get('email');
    const code = params.get('code');
    if (page === '/email-login' && email && code) {
      history.replaceState(null, '', '/');
      await this.loggedIn(
        await this.client.auth.verifyEmailLogin({ email, code }),
      );
      return;
    }
    const token = params.get('token');
    if (!token || (page !== '/verify-email' && page !== '/reset-password')) {
      return;
    }
    history.replaceState(null, '', '/');
    if (page === '/reset-password') {
      this.resetToken.set(token);
      return;
    }
    const verified = await this.client.auth.verifyEmail(token);
    if (this.user()?.id === verified.id) {
      this.user.set(verified);
    }
    this.notice.set('Your email address is confirmed.');
  }

  protected login(): Promise<void> {
    return this.run(async () => {
      await this.loggedIn(
        await this.client.auth.login(this.email(), this.password()),
      );
    });
  }

  /** A login's answer: the session, or the code step when two-factor is on for the account (docs/auth/two-factor.md). */
  private async loggedIn(result: LoginResult): Promise<void> {
    if ('ticket' in result) {
      this.twoFactorTicket.set(result.ticket);
      this.twoFactorCode.set('');
      this.useRecoveryCode.set(false);
      return;
    }
    this.user.set(result.user);
    await this.afterLogin();
  }

  /** The second step of a login: a code from the authenticator app, or a recovery code. */
  protected verifyTwoFactor(): Promise<void> {
    return this.run(async () => {
      const code = this.twoFactorCode().trim();
      const session = await this.client.auth
        .verifyTwoFactor(
          this.twoFactorTicket(),
          this.useRecoveryCode() ? { recoveryCode: code } : { code },
        )
        .catch((e: unknown) => {
          // Expired, used, or too many wrong codes: back to the login form.
          if ((e as { code?: string }).code !== 'invalid_code') {
            this.twoFactorTicket.set(null);
          }
          throw e;
        });
      this.twoFactorTicket.set(null);
      this.twoFactorCode.set('');
      this.user.set(session.user);
      await this.afterLogin();
    });
  }

  /** Two-factor setup: the QR code to scan with the authenticator app. The password when the account has one. */
  protected setUpTwoFactor(): Promise<void> {
    return this.run(async () => {
      const password = this.loginMethodsHavePassword()
        ? this.password()
        : undefined;
      const { otpauthUrl, secret } =
        await this.client.auth.twoFactor.setup(password);
      this.twoFactorSetup.set({ qrCode: await toDataURL(otpauthUrl), secret });
      this.twoFactorCode.set('');
    });
  }

  protected enableTwoFactor(): Promise<void> {
    return this.run(async () => {
      this.recoveryCodes.set(
        await this.client.auth.twoFactor.enable(this.twoFactorCode().trim()),
      );
      this.twoFactorSetup.set(null);
      this.twoFactorCode.set('');
      this.password.set('');
      this.user.set(await this.client.auth.me());
      this.notice.set(
        'Two-factor authentication is on. Keep your recovery codes somewhere safe.',
      );
    });
  }

  protected disableTwoFactor(): Promise<void> {
    return this.run(async () => {
      const password = this.loginMethodsHavePassword()
        ? this.password()
        : undefined;
      await this.client.auth.twoFactor.disable(
        { code: this.twoFactorCode().trim() },
        password,
      );
      this.twoFactorCode.set('');
      this.password.set('');
      this.recoveryCodes.set([]);
      this.user.set(await this.client.auth.me());
      this.notice.set('Two-factor authentication is off.');
    });
  }

  protected newRecoveryCodes(): Promise<void> {
    return this.run(async () => {
      const password = this.loginMethodsHavePassword()
        ? this.password()
        : undefined;
      this.recoveryCodes.set(
        await this.client.auth.twoFactor.recoveryCodes(
          this.twoFactorCode().trim(),
          password,
        ),
      );
      this.twoFactorCode.set('');
      this.password.set('');
    });
  }

  protected saveName(name: string): Promise<void> {
    return this.run(async () => {
      this.user.set(await this.client.auth.updateUser({ name }));
      this.notice.set('Saved.');
    });
  }

  /** The password when the account has one; else the backend asks for a recent login. */
  private currentPassword(): string | undefined {
    return this.loginMethodsHavePassword() ? this.password() : undefined;
  }

  protected changeEmail(): Promise<void> {
    return this.run(async () => {
      const email = this.newEmail().trim();
      await this.client.auth.changeEmail({ email, password: this.currentPassword() });
      this.newEmail.set('');
      this.password.set('');
      this.notice.set(`Open the link we sent to ${email} to use it.`);
    });
  }

  protected changePassword(): Promise<void> {
    return this.run(async () => {
      await this.client.auth.changePassword({ password: this.currentPassword(), newPassword: this.newPassword() });
      this.newPassword.set('');
      this.password.set('');
      this.notice.set('Your password is changed. Your other devices are logged out.');
      await Promise.all([this.loadSessions(), this.loadLoginMethods()]);
    });
  }

  protected endSession(session: UserSession): Promise<void> {
    return this.run(async () => {
      await this.client.auth.endSession(session.id);
      await this.loadSessions();
    });
  }

  protected deleteAccount(): Promise<void> {
    if (!confirm('Delete your account and everything in it? This cannot be undone.')) return Promise.resolve();
    return this.run(async () => {
      this.lobbyChannel?.untrack();
      await this.client.auth.deleteAccount({
        password: this.currentPassword(),
        ...(this.user()?.twoFactor && { code: this.twoFactorCode().trim() }),
      });
      this.forget();
      this.notice.set('Your account is deleted.');
    });
  }

  protected logout(): Promise<void> {
    return this.run(async () => {
      // Out of the lobby's members (the next login may be someone else).
      this.lobbyChannel?.untrack();
      await this.client.auth.logout();
      this.forget();
    });
  }

  /** Nothing of the user stays on the page. */
  private forget(): void {
    this.user.set(null);
    this.sessions.set([]);
    this.password.set('');
    this.lobby.set([]);
    this.projects.set([]);
    this.files.set([]);
    this.avatarUrl.set(null);
    this.adminOverview.set(null);
    this.loginMethods.set([]);
    this.twoFactorSetup.set(null);
    this.recoveryCodes.set([]);
  }

  /**
   * A profile picture, from upload to the page (docs/features/storage.md, "Example: a profile picture"): upload it as a public
   * file, save its id on my profile (SQL), then show it from its path's public URL. The previous picture is deleted.
   */
  protected changeAvatar(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return Promise.resolve();
    return this.run(async () => {
      const previous = (await this.client.rpc('my_profile')).avatar_file_id;
      const picture = await this.client.storage.upload(file, { public: true });
      const profile = await this.client.rpc('set_avatar', {
        file_id: picture.id,
      });
      input.value = '';
      this.showAvatar(profile);
      if (previous) await this.client.storage.delete(previous);
      await this.loadFiles();
    });
  }

  protected createProject(): Promise<void> {
    return this.run(async () => {
      await this.client.rpc('create_project', {
        project_name: this.newProject(),
      });
      this.newProject.set('');
      await this.loadProjects();
    });
  }

  protected deleteProject(project: ProjectRow): Promise<void> {
    return this.run(async () => {
      await this.client.rpc('delete_project', { project_id: project.id });
      await this.loadProjects();
    });
  }

  protected uploadFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return Promise.resolve();
    return this.run(async () => {
      await this.client.storage.upload(file);
      input.value = '';
      await this.loadFiles();
    });
  }

  protected deleteFile(file: StoredFile): Promise<void> {
    return this.run(async () => {
      await this.client.storage.delete(file.id);
      await this.loadFiles();
    });
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  private async afterLogin(): Promise<void> {
    this.password.set('');
    this.listen();
    const user = this.user();
    if (user) this.lobbyChannel?.track({ name: user.email });
    await this.loadData();
  }

  /**
   * Realtime (docs/features/realtime.md): my projects created or deleted elsewhere (another tab, another device) appear here
   * without reloading. Registered once: the client closes the stream on logout and reopens it on the next login.
   */
  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    const reload = () => {
      if (this.user()) void this.run(() => this.loadProjects());
    };
    this.client.realtime.on('user', 'project_created', reload);
    this.client.realtime.on('user', 'project_deleted', reload);
    // Events were possibly missed (away too long): reload everything.
    this.client.realtime.onResync(() => {
      if (this.user()) void this.run(() => this.loadData());
    });

    // The lobby: a live channel (WebSocket) for every logged-in user. Messages are not stored: you see those sent
    // while you are here.
    this.lobbyChannel = this.client.realtime.channel('room:lobby');
    this.lobbyChannel.on<LobbyMessage>('message', ({ payload }) => {
      this.lobby.update((messages) => [...messages, payload].slice(-50));
    });
    // Presence: each tab tracks its user's email; a user with two tabs is shown once.
    this.lobbyChannel.onPresence<{ name: string }>((members) => {
      this.lobbyHere.set([...new Set(members.map((m) => m.state.name))].sort());
    });
  }

  protected sendToLobby(): void {
    const text = this.lobbyMessage().trim();
    const user = this.user();
    if (!text || !user || !this.lobbyChannel) return;
    const message: LobbyMessage = { name: user.email, text };
    // Others receive it; the sender doesn't get its own broadcast back, so it is shown here.
    if (this.lobbyChannel.broadcast('message', message)) {
      this.lobby.update((messages) => [...messages, message].slice(-50));
      this.lobbyMessage.set('');
    } else {
      this.error.set('Not connected to the lobby yet');
    }
  }

  private async loadData(): Promise<void> {
    await Promise.all([
      this.loadProjects(),
      this.loadFiles(),
      this.loadProfile(),
      this.loadAdminOverview(),
      this.loadLoginMethods(),
      this.loadPasskeys(),
      this.loadSessions(),
    ]);
  }

  private async loadSessions(): Promise<void> {
    if (this.externalAuth) return; // the login server has them
    this.sessions.set(await this.client.auth.sessions());
  }

  private async loadPasskeys(): Promise<void> {
    if (!this.passkeysOn()) return;
    this.passkeys.set(await this.client.auth.passkeys.list());
  }

  private async loadLoginMethods(): Promise<void> {
    if (this.externalAuth) return; // the login server has them
    this.loginMethods.set(await this.client.auth.loginMethods());
  }

  /** Only for admins: the role is in the user (`roles`), and the SQL function checks it again. */
  private async loadAdminOverview(): Promise<void> {
    if (!this.user()?.roles.includes('admin')) return;
    this.adminOverview.set(
      (await this.client.rpc('admin_overview')) as AdminOverview,
    );
  }

  private async loadProfile(): Promise<void> {
    this.showAvatar(await this.client.rpc('my_profile'));
  }

  private showAvatar(profile: ProfileTypeRow): void {
    const path = profile.avatar_path;
    this.avatarUrl.set(path ? this.client.storage.publicUrl(path) : null);
  }

  private async loadProjects(): Promise<void> {
    this.projects.set(await this.client.rpc('list_my_projects'));
  }

  private async loadFiles(): Promise<void> {
    this.files.set(await this.client.storage.list());
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.error.set(null);
    this.notice.set(null);
    try {
      await action();
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : String(e));
    }
  }
}
