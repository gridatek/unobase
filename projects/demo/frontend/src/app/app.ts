import { Component, inject, isDevMode, OnInit, signal } from '@angular/core';
import type { Channel } from '@unobase/client';
import { toDataURL } from 'qrcode';

import {
  answer,
  Api,
  EXTERNAL_AUTH,
  LoginMethod,
  Passkey,
  Project,
  StoredFile,
  StoredFiles,
  User,
  UserSession,
} from './api';

/** What admin_overview returns (a jsonb, so its type isn't generated). */
interface AdminOverview {
  users: number;
  projects: number;
}

/** The messages for the errors a provider login or an email's link comes back with (`?error=<code>`). */
const LOGIN_ERRORS: Record<string, string> = {
  access_denied: 'Login cancelled.',
  account_not_linked:
    'An account already uses this email address. Log in to it as you usually do, and confirm its address if you never did. ' +
    "If this provider doesn't say that the address is yours, it can't open the account.",
  unable_to_link_account: "This provider doesn't say that your email address is yours: it can't be linked.",
  email_not_verified: 'Confirm your email address with the link we sent you, then log in again.',
  state_mismatch: 'This login took too long, or started in another browser. Try again.',
  oauth_provider_not_found: "This provider doesn't answer: try again later.",
  BANNED_USER: 'This account is banned.',
  email_not_found: 'The provider gave no email address: an account needs one.',
  account_already_linked_to_different_user:
    'This provider account is already linked to another user.',
  email_does_not_match: "The provider account's email address isn't yours.",
  INVALID_TOKEN: 'This link does not work any more: ask for a new one.',
  TOKEN_EXPIRED: 'This link has expired: ask for a new one.',
};
/** Where the links that confirm an address come back to. */
const CONFIRMED_PAGE = '/?confirmed';

/** A lobby message: not saved. */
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
  /** Accounts and logins: Better Auth's own client. */
  private readonly auth = inject(Api).auth;

  /** External mode (docs/auth/external-auth.md): users log in at the login server (Keycloak); no forms here. */
  protected readonly externalAuth = inject(EXTERNAL_AUTH);

  /** A development build (nx run demo-frontend:serve), where the backend runs in dev mode and serves /api/docs. */
  protected readonly devMode = isDevMode();

  protected readonly user = signal<User | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  /** A message for the user that isn't an error ("we sent you an email"). */
  protected readonly notice = signal<string | null>(null);
  /** The token of the password reset email's link, while its page (/reset-password) is open. */
  protected readonly resetToken = signal<string | null>(null);

  /** The ways to log in the backend offers (client.authConfig()): the password form and a button per provider. */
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
  /** A login waiting for its code. */
  protected readonly codeAsked = signal(false);
  /** The code typed for the second step. */
  protected readonly twoFactorCode = signal('');
  /** The second step with a recovery code instead of the authenticator app. */
  protected readonly useRecoveryCode = signal(false);
  /** Setting it up: the QR code of the new secret, and the secret to type by hand. */
  protected readonly twoFactorSetup = signal<{
    qrCode: string;
    secret: string;
    recoveryCodes: string[];
  } | null>(null);
  /** The recovery codes, shown once after turning it on (or making new ones). */
  protected readonly recoveryCodes = signal<string[]>([]);

  protected readonly email = signal('');
  protected readonly password = signal('');

  /** Where I am logged in (docs/auth/account.md). */
  protected readonly sessions = signal<(UserSession & { current: boolean })[]>([]);
  protected readonly newEmail = signal('');
  protected readonly newPassword = signal('');

  /** My profile picture's URL: read by the browser straight from the storage (docs/features/storage.md). */
  protected readonly avatarUrl = signal<string | null>(null);

  /** Admins only: figures about the whole app (the admin_overview SQL function). */
  protected readonly adminOverview = signal<AdminOverview | null>(null);

  protected readonly projects = signal<Project[]>([]);
  protected readonly newProject = signal('');
  protected readonly files = signal<StoredFile[]>([]);
  /** Where the files older than those start; null: there are none. */
  protected readonly olderFiles = signal<string | null>(null);
  /** Goes up each time the files are read from the start: what was asked for before is dropped. */
  private fileList = 0;

  protected readonly lobby = signal<LobbyMessage[]>([]);
  protected readonly lobbyMessage = signal('');
  /** Who is in the lobby now, by email. */
  protected readonly lobbyHere = signal<string[]>([]);

  private listening = false;
  private lobbyChannel: Channel | null = null;

  async ngOnInit(): Promise<void> {
    // Back from a provider with an error (/login?error=…): shown once loaded, the address bar goes back to /.
    const loginError = this.loginError();
    const confirmed = new URLSearchParams(location.search).has('confirmed');
    if (confirmed) history.replaceState(null, '', '/');
    await this.run(async () => {
      const [user, ways] = await Promise.all([this.currentUser(), this.client.authConfig()]);
      this.user.set(user);
      if (user) await this.afterLogin();
      if (ways.mode === 'external') return;
      this.passwordLogin.set(ways.password);
      this.emailLoginOn.set(ways.emailLogin);
      this.passkeysOn.set(ways.passkeys && 'PublicKeyCredential' in window);
      this.twoFactorOn.set(ways.twoFactor);
      this.providers.set(ways.providers);
      if (user) await this.loadPasskeys();
      await this.openEmailLink();
    });
    if (confirmed && !loginError) this.notice.set('Your email address is confirmed.');
    if (loginError) this.error.set(loginError);
    this.loading.set(false);
  }

  /** Who is logged in, with their roles; null for a visitor. */
  private async currentUser(): Promise<User | null> {
    if (this.client.external) return this.client.external.user();
    return ((await answer(this.auth.getSession()))?.user ?? null) as User | null;
  }

  /** Email login (docs/auth/passwordless.md): a code by email; the form for it is shown. */
  protected sendLoginCode(): Promise<void> {
    return this.run(async () => {
      const email = this.email().trim();
      await answer(this.auth.emailOtp.sendVerificationOtp({ email, type: 'sign-in' }));
      this.codeSentTo.set(email);
      this.code.set('');
      this.notice.set(
        `We sent a login code to ${email}: type it below, or open the link in the email.`,
      );
    });
  }

  protected verifyLoginCode(): Promise<void> {
    return this.run(async () => {
      const result = await answer(this.auth.signIn.emailOtp({ email: this.codeSentTo()!, otp: this.code().trim() }));
      this.codeSentTo.set(null);
      this.code.set('');
      await this.loggedIn(result);
    });
  }

  /** External mode: to the login server's page, and back logged in (or straight back, when another app logged in). */
  protected loginExternal(): Promise<void> {
    return this.run(() => this.client.external!.login());
  }

  /** Logs in with a provider (docs/auth/social-login.md): the page leaves for the provider's, and comes back logged in. */
  protected loginWith(provider: string): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.signIn.social({ provider, callbackURL: '/', errorCallbackURL: '/login' }));
    });
  }

  /** Adds a provider to the logged-in user: the page leaves for the provider's, and comes back here, linked. */
  protected link(provider: string): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.linkSocial({ provider, callbackURL: '/', errorCallbackURL: '/' }));
    });
  }

  /** Logs in with a passkey: the browser or the device asks which one, and for Face ID, a fingerprint or the PIN. */
  protected loginWithPasskey(): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.signIn.passkey());
      await this.loggedIn();
    });
  }

  protected addPasskey(): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.passkey.addPasskey());
      await this.loadPasskeys();
      this.notice.set('Passkey added: you can log in with it.');
    });
  }

  protected renamePasskey(passkey: Passkey, name: string): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.passkey.updatePasskey({ id: passkey.id, name }));
      await this.loadPasskeys();
    });
  }

  protected removePasskey(passkey: Passkey): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.passkey.deletePasskey({ id: passkey.id }));
      await this.loadPasskeys();
    });
  }

  protected unlink(method: LoginMethod): Promise<void> {
    return this.run(async () => {
      const unlinked = await this.auth.unlinkAccount({ accountId: method.id });
      if (unlinked.error?.code === 'SESSION_NOT_FRESH') {
        throw new Error('Log out and in again first: your login is more than a day old.');
      }
      await answer(Promise.resolve(unlinked));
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
    return this.loginMethods().some((m) => m.providerId === 'credential');
  }

  /** The providers that are on and not linked yet to the logged-in user. */
  protected linkable(): { id: string; name: string }[] {
    const linked = new Set(this.loginMethods().map((m) => m.providerId));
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
      const signup = await answer(
        this.auth.signUp.email({
          email: this.email(),
          password: this.password(),
          name: '',
          locale: navigator.language,
          callbackURL: CONFIRMED_PAGE,
        }),
      );
      if (signup.token === null) {
        // The backend requires a confirmed address before the first login (auth.require-verified-email).
        this.notice.set(
          'Account created: open the link we sent you by email, then log in.',
        );
        return;
      }
      await this.loggedIn();
    });
  }

  protected forgotPassword(): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.requestPasswordReset({ email: this.email() }));
      this.notice.set(
        'If an account has this address, we sent it a link to choose a new password.',
      );
    });
  }

  protected resetPassword(): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.resetPassword({ token: this.resetToken()!, newPassword: this.password() }));
      this.resetToken.set(null);
      this.password.set('');
      this.notice.set('Your password is changed: log in with it.');
    });
  }

  protected resendVerification(): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.sendVerificationEmail({ email: this.user()!.email, callbackURL: CONFIRMED_PAGE }));
      this.notice.set('We sent you a new link.');
    });
  }

  /**
   * The pages the links in emails open: /reset-password?token=… (docs/auth/authentication.md) shows the new password
   * form; /email-login?email=…&code=… (docs/auth/passwordless.md) logs in (a page that posts the code, not a link that
   * logs in by itself: mail scanners open links). The address bar goes back to / after.
   */
  private async openEmailLink(): Promise<void> {
    const params = new URLSearchParams(location.search);
    const [token, email, code] = [params.get('token'), params.get('email'), params.get('code')];
    if (location.pathname === '/reset-password' && token) {
      history.replaceState(null, '', '/');
      this.resetToken.set(token);
    } else if (location.pathname === '/email-login' && email && code) {
      history.replaceState(null, '', '/');
      await this.loggedIn(await answer(this.auth.signIn.emailOtp({ email, otp: code })));
    }
  }

  protected login(): Promise<void> {
    return this.run(async () => {
      await this.loggedIn(await answer(this.auth.signIn.email({ email: this.email(), password: this.password() })));
    });
  }

  /** A login's answer: the session, or the code step when two-factor is on for the account (docs/auth/two-factor.md). */
  private async loggedIn(result: object = {}): Promise<void> {
    if ('twoFactorRedirect' in result) {
      this.codeAsked.set(true);
      this.twoFactorCode.set('');
      this.useRecoveryCode.set(false);
      return;
    }
    this.user.set(await this.currentUser());
    await this.afterLogin();
  }

  /** The second step of a login: a code from the authenticator app, or a recovery code. */
  protected verifyTwoFactor(): Promise<void> {
    return this.run(async () => {
      const code = this.twoFactorCode().trim();
      const { error } = this.useRecoveryCode()
        ? await this.auth.twoFactor.verifyBackupCode({ code })
        : await this.auth.twoFactor.verifyTotp({ code });
      if (error) {
        // Expired, or too many wrong codes: back to the login form.
        if (!['INVALID_CODE', 'INVALID_BACKUP_CODE'].includes(error.code ?? '')) this.codeAsked.set(false);
        throw new Error(error.message);
      }
      this.codeAsked.set(false);
      this.twoFactorCode.set('');
      await this.loggedIn();
    });
  }

  /** Two-factor setup: the QR code to scan with the authenticator app. The password when the account has one. */
  protected setUpTwoFactor(): Promise<void> {
    return this.run(async () => {
      const setup = await answer(this.auth.twoFactor.enable(this.currentPassword()));
      if (setup.method !== 'totp') return;
      this.twoFactorSetup.set({
        qrCode: await toDataURL(setup.totpURI),
        secret: new URL(setup.totpURI).searchParams.get('secret')!,
        recoveryCodes: setup.backupCodes,
      });
      this.twoFactorCode.set('');
    });
  }

  protected enableTwoFactor(): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.twoFactor.verifyTotp({ code: this.twoFactorCode().trim() }));
      this.recoveryCodes.set(this.twoFactorSetup()!.recoveryCodes);
      this.twoFactorSetup.set(null);
      this.twoFactorCode.set('');
      this.password.set('');
      this.user.set(await this.currentUser());
      this.notice.set(
        'Two-factor authentication is on. Keep your recovery codes somewhere safe.',
      );
    });
  }

  protected disableTwoFactor(): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.twoFactor.disable(this.currentPassword()));
      this.password.set('');
      this.recoveryCodes.set([]);
      this.user.set(await this.currentUser());
      this.notice.set('Two-factor authentication is off.');
    });
  }

  protected newRecoveryCodes(): Promise<void> {
    return this.run(async () => {
      const { backupCodes } = await answer(this.auth.twoFactor.generateBackupCodes(this.currentPassword()));
      this.recoveryCodes.set(backupCodes);
      this.password.set('');
    });
  }

  protected saveName(name: string): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.updateUser({ name }));
      this.user.set(await this.currentUser());
      this.notice.set('Saved.');
    });
  }

  /** The password when the account has one; else the backend asks for a recent login (its type wants one always). */
  private currentPassword(): { password: string } {
    return (this.loginMethodsHavePassword() ? { password: this.password() } : {}) as { password: string };
  }

  protected changeEmail(): Promise<void> {
    return this.run(async () => {
      const newEmail = this.newEmail().trim();
      const { email, emailVerified } = this.user()!;
      await answer(this.auth.changeEmail({ newEmail, callbackURL: CONFIRMED_PAGE }));
      this.newEmail.set('');
      // A confirmed address agrees first; one never confirmed is changed at once.
      this.notice.set(
        emailVerified
          ? `Open the link we sent to ${email}, then the one we send to ${newEmail}.`
          : `Open the link we sent to ${newEmail}.`,
      );
      this.user.set(await this.currentUser());
    });
  }

  protected changePassword(): Promise<void> {
    return this.run(async () => {
      await answer(
        this.auth.changePassword({
          currentPassword: this.password(),
          newPassword: this.newPassword(),
          revokeOtherSessions: true,
        }),
      );
      this.newPassword.set('');
      this.password.set('');
      this.notice.set('Your password is changed. Your other devices are logged out.');
      await Promise.all([this.loadSessions(), this.loadLoginMethods()]);
    });
  }

  protected endSession(session: UserSession): Promise<void> {
    return this.run(async () => {
      await answer(this.auth.revokeSession({ token: session.token }));
      await this.loadSessions();
    });
  }

  protected deleteAccount(): Promise<void> {
    if (!confirm('Delete your account and everything in it? This cannot be undone.')) return Promise.resolve();
    return this.run(async () => {
      await answer(this.auth.deleteUser(this.currentPassword()));
      this.forget();
      this.notice.set('Your account is deleted.');
    });
  }

  protected logout(): Promise<void> {
    return this.run(async () => {
      if (this.client.external) await this.client.external.logout();
      // Of this app only: without it, the browser goes on to log out of the login provider too, when it has a page for it.
      else await answer(this.auth.signOut({ disableRedirect: true }));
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
    this.fileList++;
    this.files.set([]);
    this.olderFiles.set(null);
    this.avatarUrl.set(null);
    this.adminOverview.set(null);
    this.loginMethods.set([]);
    this.twoFactorSetup.set(null);
    this.recoveryCodes.set([]);
  }

  /**
   * A profile picture, from upload to the page (docs/features/storage.md, "Example: a profile picture"): upload it as a public
   * file, save its id on my profile (SQL), then show the URL the API returns. The previous picture is deleted.
   */
  protected changeAvatar(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return Promise.resolve();
    return this.run(async () => {
      const picture = await this.client.storage.upload(file, { bucket: 'avatars' });
      const profile = await this.client.rpc('set_avatar', {
        file_id: picture.id,
      });
      input.value = '';
      this.avatarUrl.set(profile.avatar_url);
      await this.loadFiles();
    });
  }

  protected createProject(): Promise<void> {
    return this.run(async () => {
      const name = this.newProject();
      await this.client.rpc('create_project', { project_name: name });
      if (this.newProject() === name) this.newProject.set('');
      await this.loadProjects();
    });
  }

  protected deleteProject(project: Project): Promise<void> {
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

  protected showOlderFiles(): Promise<void> {
    return this.run(async () => {
      const [list, before] = [this.fileList, this.olderFiles()];
      // Not after a new list, or another click, meanwhile.
      const found = await this.listFiles(() => this.fileList === list && this.olderFiles() === before, before);
      if (!found) return;
      this.error.set(null); // of another click
      this.files.update((shown) => [...shown, ...found.files]);
      this.olderFiles.set(found.older);
    });
  }

  protected downloadFile(file: StoredFile): Promise<void> {
    return this.run(async () => {
      const link = document.createElement('a');
      link.download = file.name;
      link.href = URL.createObjectURL(await this.client.storage.download(file.id));
      try {
        link.click();
      } finally {
        URL.revokeObjectURL(link.href);
      }
    });
  }

  protected deleteFile(file: StoredFile): Promise<void> {
    return this.run(async () => {
      await this.client.storage.delete(file.id);
      this.files.update((shown) => shown.filter(({ id }) => id !== file.id));
      await this.loadFiles();
    });
  }

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  private async afterLogin(): Promise<void> {
    this.password.set('');
    this.listen();
    await this.loadData();
  }

  /**
   * Realtime (docs/features/realtime.md): my projects created or deleted elsewhere (another tab, another device) appear here
   * without reloading. Once: the client closes the connection on logout and opens it again on the next login.
   */
  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    const reload = () => {
      if (this.user()) void this.run(() => this.loadProjects());
    };
    const mine = this.client.channel('user');
    mine.on('project_created', reload);
    mine.on('project_deleted', reload);
    // Something was possibly missed (away too long): reload everything.
    mine.onResync(() => {
      if (this.user()) void this.run(() => this.loadData());
    });

    // The lobby: a channel for every logged-in user. Messages are not saved: you see those sent while you are here.
    const lobby = this.client.channel('room:lobby');
    this.lobbyChannel = lobby;
    lobby.on<LobbyMessage>('message', (message) => {
      this.lobby.update((messages) => [...messages, message].slice(-50));
    });
    // Shown by their email, which the backend adds (channels.ts); a user with two tabs is shown once.
    lobby.onJoined(() => lobby.track());
    lobby.onMembers<{ name: string }>((members) => {
      this.lobbyHere.set([...new Set(members.map((m) => m.state.name))].sort());
    });
  }

  protected sendToLobby(): void {
    const text = this.lobbyMessage().trim();
    const user = this.user();
    if (!text || !user || !this.lobbyChannel) return;
    const message: LobbyMessage = { name: user.email, text };
    // The others receive it; the sender doesn't get its own message back, so it is shown here.
    if (this.lobbyChannel.send('message', message)) {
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
    const [current, sessions] = [await answer(this.auth.getSession()), await answer(this.auth.listSessions())];
    this.sessions.set(sessions.map((s) => ({ ...s, current: s.token === current?.session.token })));
  }

  private async loadPasskeys(): Promise<void> {
    if (!this.passkeysOn()) return;
    this.passkeys.set(await answer(this.auth.passkey.listUserPasskeys()));
  }

  private async loadLoginMethods(): Promise<void> {
    if (this.externalAuth) return; // the login server has them
    this.loginMethods.set(await answer(this.auth.listAccounts()));
  }

  /** Only for admins: the role is in the user (`roles`), and the SQL function checks it again. */
  private async loadAdminOverview(): Promise<void> {
    if (!this.user()?.roles.includes('admin')) return;
    this.adminOverview.set(
      (await this.client.rpc('admin_overview')) as unknown as AdminOverview,
    );
  }

  private async loadProfile(): Promise<void> {
    this.avatarUrl.set((await this.client.rpc('my_profile')).avatar_url);
  }

  private async loadProjects(): Promise<void> {
    this.projects.set(await this.client.rpc('list_my_projects'));
  }

  private async loadFiles(): Promise<void> {
    const list = ++this.fileList;
    const found = await this.listFiles(() => this.fileList === list);
    if (!found) return;
    this.files.set(found.files);
    this.olderFiles.set(found.older);
  }

  /** Null when it comes too late to be shown, an error too. */
  private async listFiles(wanted: () => boolean, before?: string | null): Promise<StoredFiles | null> {
    try {
      const found = await this.client.storage.list({ before });
      return wanted() ? found : null;
    } catch (e) {
      if (wanted()) throw e;
      return null;
    }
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
