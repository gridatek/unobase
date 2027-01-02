/**
 * What Unobase adds to Better Auth (docs/auth/better-auth.md, "What Unobase adds"), as Better Auth's own options and hooks: its
 * endpoints stay as they are, for its own clients. The emails are sent from SQL, a few at most; links go back to
 * the frontend; a used authenticator code, an unconfirmed address and an old login are refused where they matter.
 */
import { ApiError, type Db, type UnobaseConfig } from '@unobase/core';
import { callerState, type FoundSession, type Frontend, frontendNamed, hashToken, READ_TABLES_ROLE, requestState } from '@unobase/core/internal';
import type { AuthContext, BetterAuthOptions, GenericEndpointContext, Session, User as AuthUser } from 'better-auth';
import { APIError, createAuthMiddleware, createEmailVerificationToken } from 'better-auth/api';
import { deleteSessionCookie, expireCookie } from 'better-auth/cookies';

import { APP_HEADER, askingApp, keepApp, linkFor, pageOf } from './asking-app.ts';
import { providerList } from './providers.ts';

/** How long the links of the emails work, in seconds (docs/auth/authentication.md). */
const VERIFY_EMAIL_SECONDS = 24 * 60 * 60;
export const RESET_PASSWORD_SECONDS = 60 * 60;
/** At most one email of each kind per address in this time, and so many an hour: no flooding someone's inbox. */
const EMAIL_INTERVAL_SECONDS = 60;
const EMAILS_AN_HOUR = 5;
/** An accepted authenticator code is refused again for this long: it covers the clock drift allowed. */
const USED_CODE_SECONDS = 120;
/** So many wrong passwords in a row lock an account's logins by password this long (seconds): as its second step. */
export const PASSWORD_LOCK = { max: 10, window: 15 * 60 };
/** Those logins, the `username` and `phoneNumber` plugins' too, and the field that names the user. */
export const PASSWORD_LOGINS: Record<string, string> = {
  '/sign-in/email': 'email',
  '/sign-in/username': 'username',
  '/sign-in/phone-number': 'phoneNumber',
};
/** Without a password, a session older than this can't change two-factor: log in again (Better Auth's fresh age). */
const FRESH_SESSION_SECONDS = 24 * 60 * 60;

/** The fields of a request that hold a page to go to afterwards. */
const PAGE_FIELDS = ['callbackURL', 'redirectTo', 'errorCallbackURL', 'newUserCallbackURL'];
/** The frontend's page that asks for a new password, with `?token=`. */
const RESET_PAGE = '/reset-password';
/** The pages when the request names none: the asking app's, as those it names. */
const DEFAULT_PAGES: Record<string, Readonly<Record<string, string>>> = {
  '/sign-up/email': { callbackURL: '/' },
  '/sign-in/social': { callbackURL: '/', errorCallbackURL: '/login' },
  '/link-social': { callbackURL: '/', errorCallbackURL: '/login' },
  '/send-verification-email': { callbackURL: '/' },
  '/change-email': { callbackURL: '/' },
  '/request-password-reset': { redirectTo: RESET_PAGE },
};
/**
 * What needs a confirmed address: it stays when the owner of the address takes the account back from whoever opened it with
 * that address, and would keep them out, or the other in.
 */
const CONFIRMED_ADDRESS: Record<string, string> = {
  '/passkey/generate-register-options': 'adding a passkey',
  '/two-factor/enable': 'turning on two-factor authentication',
};
/** What removes a way to log in, and the field that names it. */
const REMOVED_WAYS: Record<string, string> = { '/unlink-account': 'accountId', '/passkey/delete-passkey': 'id' };
/** What needs the password, or a recent login of a user who has none. */
const TWO_FACTOR_CHANGES = new Set(['/two-factor/enable', '/two-factor/disable', '/two-factor/generate-backup-codes']);
/** The session passed a second step: a code, or a passkey (docs/auth/two-factor.md). */
const SECOND_STEPS = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/passkey/verify-authentication',
]);

/** What a session that must still pass two-factor can reach here (docs/auth/two-factor.md, "Requiring it"). */
const TWO_FACTOR_PENDING = new Set([
  '/get-session',
  '/sign-out',
  '/admin/stop-impersonating',
  // An app's login goes to the login page (better-auth.ts).
  '/oauth2/authorize',
  // Turning it on needs a confirmed address.
  '/send-verification-email',
  '/verify-email',
]);

/** What the rest of the backend does when a session ends. */
export interface AuthEvents {
  loggedOut(token: string): void;
  /** The login server: the user takes back what they allowed an app. */
  consentWithdrawn(userId: string, clientId: string): Promise<void>;
}

type User = { id: string; email: string; emailVerified: boolean };

/** A request's session, as Better Auth gives it. */
export interface RequestSession {
  user: AuthUser & { role?: string | null; twoFactorEnabled?: boolean | null };
  session: Session & { twoFactor?: boolean | null };
}

/** The roles in Better Auth's field: names separated by commas. */
export const rolesIn = (role: string | null | undefined): string[] => (role ? role.split(',') : []);

/** A role of the user requires two-factor, and the session hasn't passed it (docs/auth/two-factor.md, "Requiring it"). */
export const twoFactorMissing = (user: object, session: object, requiredRoles: readonly string[]): boolean =>
  (session as { twoFactor?: boolean | null }).twoFactor !== true &&
  rolesIn((user as { role?: string | null }).role).some((role) => requiredRoles.includes(role));

/** Banned, and until later than now (docs/features/admin.md, "The users"). */
export function isBanned(user: object): boolean {
  const { banned, banExpires } = user as { banned?: boolean | null; banExpires?: Date | null };
  return banned === true && (!banExpires || banExpires > new Date());
}

/** The same caller for Better Auth's plugins, the rest of the backend and realtime. */
export function foundSession({ user, session }: RequestSession, requiredRoles: readonly string[]): FoundSession | null {
  // A ban ends the sessions, not the API keys.
  if (isBanned(user)) return null;
  return {
    user: {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      name: user.name,
      image: user.image ?? null,
      roles: rolesIn(user.role),
      twoFactor: user.twoFactorEnabled === true,
    },
    twoFactor: session.twoFactor === true,
    twoFactorMissing: twoFactorMissing(user, session, requiredRoles),
    tokenRoles: null,
    impersonatedBy: (session as { impersonatedBy?: string | null }).impersonatedBy ?? null,
  };
}

/** What such a session gets, everywhere else. `on`: the user has set it up. */
export const twoFactorRequired = (on: boolean): ApiError =>
  new ApiError(
    403,
    'two_factor_required',
    on
      ? 'Enter a code from your authenticator app first'
      : 'Your role requires two-factor authentication: set it up first',
  );

/** Auth routes run before the backend's session middleware. Plugin callbacks and their SQL share this state. */
export function setCaller(db: Db, config: UnobaseConfig, path: string, session: RequestSession): void {
  const caller = foundSession(session, config.auth.twoFactor?.requiredRoles ?? []);
  if (caller?.twoFactorMissing && !TWO_FACTOR_PENDING.has(path) && !path.startsWith('/two-factor/')) {
    throw twoFactorRequired(caller.user.twoFactor);
  }
  Object.assign(requestState('auth', db.sql), callerState(caller));
}

/** A role's name (docs/auth/authentication.md, "Roles"): the same rule as ub.grant_role's. */
const ROLE = /^[a-z][a-z0-9_]{0,62}$/;

/** What is written of a user, its roles as SQL keeps them: sorted, each once. */
function withRoles<T extends object>(user: T): { data: T } {
  const { role } = user as { role?: string | null };
  if (role === undefined) return { data: user };
  const names = role ? role.split(',') : [];
  for (const name of names) {
    if (!ROLE.test(name)) {
      throw refused('BAD_REQUEST', 'INVALID_ROLE', `A role is a lowercase word (letters, digits, _), not "${name}"`);
    }
  }
  return { data: { ...user, role: [...new Set(names)].sort().join(',') } };
}

const rolesOf = (user: object): string[] => (user as { role?: string | null }).role?.split(',') ?? [];

/** Every row of the project: a right that no admin gives, to themselves first (docs/features/admin.md, "The tables"). */
const givesTables = (user: object): boolean => rolesOf(user).includes(READ_TABLES_ROLE);
const fromSqlOnly = () =>
  refused(
    'FORBIDDEN',
    'YOU_ARE_NOT_ALLOWED_TO_CHANGE_USERS_ROLE',
    `The ${READ_TABLES_ROLE} role is given in SQL only: SELECT ub.grant_role(id, '${READ_TABLES_ROLE}') FROM ub.users WHERE email = …`,
  );

/** The admin's endpoints that open someone's account, with Better Auth's own code to refuse them. */
const TAKES_AN_ACCOUNT: Record<string, string> = {
  '/admin/set-user-password': 'YOU_ARE_NOT_ALLOWED_TO_SET_USERS_PASSWORD',
  '/admin/update-user': 'YOU_ARE_NOT_ALLOWED_TO_UPDATE_USERS',
};

export function authRules(
  db: Db,
  config: UnobaseConfig,
  events: AuthEvents,
  context: () => Promise<AuthContext>,
  sessionOf: (headers: Headers) => Promise<RequestSession | null>,
) {
  /** The main frontend: the notices' links. */
  const main = config.appUrl;

  /** Whether to send this email now, and counts it, per kind and address. The count an hour is one of the rate limits. */
  const maySend = (key: string): Promise<boolean> =>
    claim(`sent:${key}`, EMAIL_INTERVAL_SECONDS, config.auth.rateLimit.enabled ? EMAILS_AN_HOUR : Infinity);

  /** True for the first to ask, until `seconds` passed; at most `hourly` times in an hour. On every instance. */
  const claim = (identifier: string, seconds: number, hourly = Infinity): Promise<boolean> =>
    db.asSystem(async (sql) => {
      // One request at a time per key: two at once can't both pass the check below.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${identifier}))`;
      const [last] = await sql<{ count: number; recent: boolean; sameHour: boolean }[]>`
        SELECT CAST(value AS integer) AS count, created_at > now() - make_interval(secs => ${seconds}) AS recent,
               expires_at > now() AS "sameHour"
        FROM ub.verifications WHERE identifier = ${identifier}`;
      if (last?.recent || (last?.sameHour && last.count >= hourly)) return false;
      if (last?.sameHour) {
        await sql`UPDATE ub.verifications SET value = ${last.count + 1}, created_at = now() WHERE identifier = ${identifier}`;
        return true;
      }
      await sql`DELETE FROM ub.verifications WHERE identifier = ${identifier}`;
      await sql`
        INSERT INTO ub.verifications (identifier, value, expires_at)
        VALUES (${identifier}, '1', now() + interval '1 hour')`;
      return true;
    });

  /**
   * Whether a password may be tried for this account ({@link passwordLogin}), and counts it: before it is checked, so that
   * many at once can't pass the limit. The counts are in Better Auth's table, which it cleans (better-auth.ts,
   * `customRules`).
   */
  const mayTryPassword = async (account: string): Promise<boolean> => {
    const now = Date.now();
    const over = now - PASSWORD_LOCK.window * 1000;
    const counted = await db.sql`
      INSERT INTO ub.rate_limits AS tries (key, count, last_request) VALUES (${passwordTries(account)}, 1, ${now})
      ON CONFLICT (key) DO UPDATE
      SET count = CASE WHEN tries.last_request <= ${over} THEN 1 ELSE tries.count + 1 END, last_request = ${now}
      WHERE tries.last_request <= ${over} OR tries.count < ${PASSWORD_LOCK.max}
      RETURNING 1`;
    return counted.length > 0;
  };
  const forgetPasswordTries = (account: string) => db.sql`DELETE FROM ub.rate_limits WHERE key = ${passwordTries(account)}`;

  const sendVerification = async (user: User, url: string, app: Frontend): Promise<void> => {
    if (await maySend(`verification:${user.email}`)) {
      await db.sql`SELECT ub.send_verification_email(${user.id}, ${user.email}, ${linkFor(config, app, url)}, ${app.name})`;
    }
  };

  /**
   * Signed up again with an address in use (auth.require-verified-email: the page's answer doesn't tell). A confirmed
   * account's owner is told by email. One never confirmed was made by them or by someone else, as this signup may be:
   * neither password is known to be the owner's, so none is kept, and the link lets them choose ({@link confirmed}).
   */
  const signedUpAgain = async (user: User, request: Request | undefined): Promise<void> => {
    const app = await askingApp(config, request);
    if (user.emailVerified) {
      if (await maySend(`account-exists:${user.email}`)) {
        await db.sql`SELECT ub.send_account_exists_email(${user.email}, ${`${app.url}/login`}, ${app.name})`;
      }
      return;
    }
    const body = (await request?.json().catch(() => null)) as { password?: unknown; callbackURL?: unknown } | null;
    if (typeof body?.password !== 'string') return;
    const { secret, baseURL, password, internalAdapter } = await context();
    const hash = (await internalAdapter.findCredentialAccount(user.id))?.password;
    if (!hash || !(await password.verify({ hash, password: body.password }))) {
      await db.sql`
        INSERT INTO ub.accounts (user_id, provider_id, account_id, updated_at)
        VALUES (${user.id}, 'credential', ${user.id}, now())
        ON CONFLICT (provider_id, account_id) DO UPDATE SET password = NULL, updated_at = now()`;
    }
    const token = await createEmailVerificationToken(secret, user.email, undefined, VERIFY_EMAIL_SECONDS, { userId: user.id });
    const back = pageOf(app, typeof body.callbackURL === 'string' ? body.callbackURL : '/');
    await sendVerification(user, `${baseURL}/verify-email?token=${token}&callbackURL=${encodeURIComponent(back)}`, app);
  };

  /**
   * The link of a verification email is opened, before the address counts as confirmed. After signups with several
   * passwords ({@link signedUpAgain}), it goes to the page that chooses one, which confirms the address (onPasswordReset).
   */
  const confirmed = async (user: User, request: Request | undefined): Promise<void> => {
    const { internalAdapter } = await context();
    const credential = await internalAdapter.findCredentialAccount(user.id);
    if (!credential || credential.password) return;
    const token = crypto.randomUUID();
    await internalAdapter.createVerificationValue({
      identifier: `reset-password:${token}`,
      value: user.id,
      expiresAt: new Date(Date.now() + RESET_PASSWORD_SECONDS * 1000),
    });
    throw new APIError('FOUND', undefined, { location: `${pageOf(await askingApp(config, request), RESET_PAGE)}?token=${token}` });
  };

  /** The project's rule, if it has one (docs/auth/authentication.md, "Who may sign up"). Null: no address was given. */
  const maySignUp = async (email: string | null): Promise<boolean> => {
    const [answer] = await db.sql<{ allowed: boolean }[]>`SELECT ub.signup_allowed(${email}) AS allowed`;
    return answer!.allowed;
  };

  /** Without an admin, nobody could give the role but from SQL. */
  const keepAnAdmin = async (userId: string): Promise<void> => {
    const [user] = await db.sql<{ last: boolean }[]>`SELECT ub.is_last_admin(${userId}) AS last`;
    if (user!.last) throw refused('CONFLICT', 'LAST_ADMIN', 'This is the last admin: make someone else an admin first');
  };

  const mayReadTables = async (userId: string): Promise<boolean> => {
    const [user] = await db.sql<{ found: boolean }[]>`
      SELECT ${READ_TABLES_ROLE} = ANY (string_to_array(role, ',')) AS found FROM ub.users WHERE id::text = ${userId}`;
    return user?.found ?? false;
  };

  /** Whether the user can still log in once this one is removed: an account at a provider now off opens nothing. */
  const keepsAWay = async (ctx: GenericEndpointContext, user: User, removed: string): Promise<boolean> => {
    const { passwordLogin, emailLogin, passkeys } = config.auth;
    if (emailLogin && user.emailVerified) return true;
    const accounts = await ctx.context.internalAdapter.findAccounts(user.id);
    const opens = ({ providerId, password }: (typeof accounts)[number]) =>
      providerId === 'credential'
        ? passwordLogin && !!password
        : ctx.context.socialProviders.some(({ id }) => id === providerId);
    if (accounts.some((account) => account.id !== removed && opens(account))) return true;
    if (!passkeys) return false;
    const others = await db.sql`SELECT 1 FROM ub.passkeys WHERE user_id = ${user.id} AND id::text <> ${removed} LIMIT 1`;
    return others.length > 0;
  };

  /** The requests that made a user: the provider's account that comes with it was not linked to an existing one. */
  const signups = new WeakSet<object>();

  /** A new password, whoever set it: a reset link asked before (by someone else, maybe) no longer works, a lock ends. */
  const passwordChanged = async (userId: string): Promise<void> => {
    await db.sql`DELETE FROM ub.verifications WHERE value = ${userId} AND identifier LIKE 'reset-password:%'`;
    const [user] = await db.sql<{ email: string }[]>`SELECT email FROM ub.users WHERE id = ${userId}`;
    if (!user) return;
    await forgetPasswordTries(user.email);
    await db.sql`SELECT ub.send_password_changed_email(${user.email}, ${main})`;
  };

  return {
    emailAndPassword: {
      sendResetPassword: async ({ user, url }, request) => {
        if (await maySend(`reset:${user.email}`)) {
          await db.sql`SELECT ub.send_password_reset_email(${user.id}, ${user.email}, ${url}, ${(await askingApp(config, request)).name})`;
        }
      },
      onPasswordReset: async ({ user }, request) => {
        // The link proved that the user reads the address; a code by phone (the phoneNumber plugin) doesn't.
        if (!user.emailVerified && request && new URL(request.url).pathname.endsWith('/api/auth/reset-password')) {
          await db.asSystem(async (sql) => {
            // Whoever linked a login provider before didn't prove it: theirs goes, as Better Auth does for a login by code.
            await sql`DELETE FROM ub.accounts WHERE user_id = ${user.id} AND provider_id <> 'credential'`;
            await sql`UPDATE ub.users SET email_verified = true, updated_at = now() WHERE id = ${user.id}`;
          });
        }
        await passwordChanged(user.id);
      },
      onExistingUserSignUp: ({ user }, request) => signedUpAgain(user, request),
    },
    emailVerification: {
      sendOnSignUp: true,
      // Refused for its address: another link, the first may be too old. A provider's login has no page to ask for it.
      sendOnSignIn: true,
      expiresIn: VERIFY_EMAIL_SECONDS,
      sendVerificationEmail: async ({ user, url }, request) => sendVerification(user, url, await askingApp(config, request)),
      beforeEmailVerification: confirmed,
    },
    user: {
      validateUserInfo: async ({ user, source: { action, method } }) => {
        if (action !== 'create-user' || method === 'admin') return undefined;
        // A guest, or a provider that gives no address: theirs is made up. One typed in a form isn't, whatever it looks like.
        const madeUp = method === 'anonymous' || (method !== 'email-password' && user.email?.endsWith('.placeholder.invalid'));
        const [error, errorDescription] = SIGNUP_NOT_ALLOWED;
        return (await maySignUp(madeUp ? null : (user.email ?? null))) ? undefined : { error, errorDescription };
      },
      changeEmail: {
        enabled: true,
        // Never confirmed (a typo at signup, a login provider that gave none): changed at once, then confirmed.
        updateEmailWithoutVerification: true,
        // From a confirmed address, that one allows it first; then the new one confirms it (sendVerificationEmail).
        sendChangeEmailConfirmation: async ({ user, newEmail, url }, request) => {
          // Counted per new address: one with a typo doesn't hold back the right one.
          if (await maySend(`change-email:${user.email}:${newEmail}`)) {
            const app = await askingApp(config, request);
            await db.sql`SELECT ub.send_email_change_email(${user.email}, ${linkFor(config, app, url)}, ${newEmail}, ${app.name})`;
          }
        },
      },
      deleteUser: { enabled: true },
    },
    databaseHooks: {
      session: { delete: { after: async (session) => events.loggedOut(session.token) } },
      account: {
        create: {
          after: async ({ userId, providerId }, ctx) => {
            if (providerId === 'credential' || !ctx || signups.has(ctx)) return;
            const name = providerList(config.auth.providers).find(({ id }) => id === providerId)?.name ?? providerId;
            await db.sql`SELECT ub.send_provider_linked_email(u.email, ${main}, ${name}) FROM ub.users u WHERE u.id = ${userId}`;
          },
        },
      },
      user: {
        create: {
          before: async (user, ctx) => {
            if (ctx) signups.add(ctx);
            if (givesTables(user)) throw fromSqlOnly();
            return withRoles(user);
          },
        },
        // By the user or by an admin.
        delete: {
          before: (user) => keepAnAdmin(user.id),
          after: async (user) => {
            const { locale = null } = user as { locale?: string | null };
            await db.sql`SELECT ub.send_account_deleted_email(${user.email}, ${main}, ${locale})`;
          },
        },
        update: {
          before: async (user, ctx) => {
            const { role } = user as { role?: string | null };
            // By an admin (/admin/set-role, /admin/update-user), who names the user.
            const { userId } = (ctx?.body ?? {}) as { userId?: string };
            if (userId && role !== undefined && !role?.split(',').includes('admin')) await keepAnAdmin(userId);
            if (userId && givesTables(user) && !(await mayReadTables(userId))) throw fromSqlOnly();
            return withRoles(user);
          },
          after: async (user, ctx) => {
            const on = (user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled === true;
            if (ctx?.path === '/two-factor/verify-totp' && on) {
              await db.sql`SELECT ub.send_two_factor_enabled_email(${user.email}, ${main})`;
            }
            if (ctx?.path === '/two-factor/disable' && !on) {
              await db.sql`SELECT ub.send_two_factor_disabled_email(${user.email}, ${main})`;
            }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const named = ctx.headers?.get(APP_HEADER);
        const app = frontendNamed(config, named);
        if (!app) throw refused('BAD_REQUEST', 'UNKNOWN_APP', `"${named}" is not a frontend of the project (apps in unobase.yaml)`);
        if (ctx.path === '/sign-in/social') await keepApp(app);
        // Not only for the rules below: without a database, Better Auth's endpoints but this one answer "not logged in".
        const session = ctx.headers && ctx.path !== '/get-session' ? await sessionOf(ctx.headers) : null;
        // The mobile app's new session belongs to this server-side call alone. Better Auth's session middleware reuses it.
        if (!ctx.request && ctx.path === '/one-time-token/generate') {
          if (!session || isBanned(session.user)) throw refused('UNAUTHORIZED', 'UNAUTHORIZED', 'No active session');
          ctx.context.session = session;
          return;
        }
        if (session && ctx.request) setCaller(db, config, ctx.path, session);
        if (session && TWO_FACTOR_CHANGES.has(ctx.path)) await requireRecentLogin(ctx, session);
        const confirmedFor = CONFIRMED_ADDRESS[ctx.path];
        if (session && confirmedFor && !session.user.emailVerified) {
          throw refused('FORBIDDEN', 'EMAIL_NOT_VERIFIED', `Confirm your email address before ${confirmedFor}`);
        }
        const input = ctx.body as Record<string, unknown> | undefined;
        // With their password or their address, an admin would log in as someone who may read the tables.
        const takes = TAKES_AN_ACCOUNT[ctx.path];
        if (session && takes && !rolesOf(session.user).includes(READ_TABLES_ROLE) && (await mayReadTables(String(input?.['userId'])))) {
          throw refused('FORBIDDEN', takes, `Only an admin with the ${READ_TABLES_ROLE} role changes the account of someone who has it`);
        }
        const removed = input?.[REMOVED_WAYS[ctx.path] ?? ''];
        if (session && typeof removed === 'string' && !(await keepsAWay(ctx, session.user, removed))) {
          throw refused('BAD_REQUEST', 'FAILED_TO_UNLINK_LAST_ACCOUNT', "You can't remove your last way to log in");
        }
        // Before Better Auth looks for the account: the answer doesn't tell whether there is one, so it can say why.
        if (ctx.path === '/sign-up/email' && typeof input?.['email'] === 'string' && !(await maySignUp(input['email'].toLowerCase()))) {
          throw refused('FORBIDDEN', ...SIGNUP_NOT_ALLOWED);
        }
        const account = config.auth.rateLimit.enabled && (await passwordLogin(ctx));
        if (account && !(await mayTryPassword(account))) {
          const message = 'Too many wrong passwords. Try again in 15 minutes, or reset your password.';
          throw refused('TOO_MANY_REQUESTS', 'ACCOUNT_TEMPORARILY_LOCKED', message);
        }
        if (session && ctx.path === '/oauth2/delete-consent' && typeof input?.['id'] === 'string') {
          const [consent] = await db.sql<{ userId: string; clientId: string }[]>`
            SELECT user_id AS "userId", client_id AS "clientId" FROM ub.oauth_consents
            WHERE id::text = ${input['id']} AND user_id = ${session.user.id}`;
          if (consent) await events.consentWithdrawn(consent.userId, consent.clientId);
        }
        if (ctx.path === '/email-otp/send-verification-otp' && typeof input?.['email'] === 'string') {
          if (input['type'] !== 'sign-in') {
            throw refused('BAD_REQUEST', 'OTP_TYPE_NOT_SUPPORTED', 'Codes by email are for logging in');
          }
          // A new code replaces the previous one: none is made that isn't sent.
          const email = input['email'].toLowerCase();
          if (!(await maySend(`email-login:${email}`))) return ctx.json({ success: true });
          // As for an unknown address when a code makes no account (auth.email-login.signup: false).
          if (!(await ctx.context.internalAdapter.findUserByEmail(email)) && !(await maySignUp(email))) return ctx.json({ success: true });
        }
        // Better Auth's own default, which better-auth.ts raises for the rest.
        if (ctx.path === '/admin/list-users') return { context: { query: { limit: 100, ...ctx.query } } };
        const body: Record<string, unknown> = { ...DEFAULT_PAGES[ctx.path], ...input };
        const pages = PAGE_FIELDS.filter((name) => typeof body[name] === 'string');
        if (pages.length === 0) return;
        for (const name of pages) body[name] = pageOf(app, body[name] as string);
        return { context: { body } };
      }),
      after: createAuthMiddleware(async (ctx) => {
        // It found the session itself: known now, for the plugins' hooks that add to it.
        if (ctx.path === '/get-session' && ctx.request && ctx.context.session) {
          setCaller(db, config, ctx.path, ctx.context.session);
        }
        const returned = ctx.context.returned as { token?: string; user?: User } | Error | undefined;
        const account = isRightPassword(returned) && (await passwordLogin(ctx));
        if (account) await forgetPasswordTries(account);
        if (ctx.path === '/admin/impersonate-user' && (returned as APIError | undefined)?.body?.code === 'BANNED_USER') {
          // Better Auth's text is for whoever is banned.
          throw refused('FORBIDDEN', 'BANNED_USER', 'This user is banned: lift the ban first');
        }
        if (!returned || returned instanceof Error) return;
        // Better Auth answers an empty list, without its limit, whatever the database says.
        if (ctx.path === '/admin/list-users' && !('limit' in returned)) {
          throw refused('INTERNAL_SERVER_ERROR', 'FAILED_TO_LIST_USERS', "The users couldn't be read");
        }
        if (ctx.path === '/sign-out') {
          // While acting as a user: the admin's own session too, kept to go back to it.
          const cookie = ctx.context.createAuthCookie('admin_session');
          const own = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
          if (own) {
            await ctx.context.internalAdapter.deleteSession(own.split(':')[0]!);
            expireCookie(ctx, cookie);
          }
        }
        const { user } = returned;
        if (SECOND_STEPS.has(ctx.path)) {
          const token = ctx.context.newSession?.session.token ?? returned.token;
          if (ctx.path === '/two-factor/verify-totp' && user && !(await claim(usedCode(user.id, ctx.body), USED_CODE_SECONDS))) {
            if (ctx.context.newSession) {
              await ctx.context.internalAdapter.deleteSession(token!);
              deleteSessionCookie(ctx);
            }
            throw refused('UNAUTHORIZED', 'INVALID_CODE', 'Invalid code');
          }
          if (token) await db.sql`UPDATE ub.sessions SET two_factor = true WHERE token = ${token}`;
        }
        if (ctx.path === '/two-factor/verify-backup-code' && user) {
          const left = await backupCodesLeft(ctx, user.id);
          await db.sql`SELECT ub.send_recovery_code_used_email(${user.email}, ${main}, ${left})`;
        }
        if (ctx.path === '/passkey/verify-registration') {
          const passkey = returned as unknown as { userId: string; name?: string };
          await db.sql`
            SELECT ub.send_passkey_added_email(u.email, ${main}, ${passkey.name ?? 'Passkey'})
            FROM ub.users u WHERE u.id = ${passkey.userId}`;
        }
        if (ctx.path === '/change-password' && user) await passwordChanged(user.id);
        if (ctx.path === '/admin/set-user-password') await passwordChanged((ctx.body as { userId: string }).userId);
        if (ctx.path === '/sign-in/email-otp') {
          // The code is used up, by who reads the address: another may be asked at once, and the count starts again.
          const { email } = ctx.body as { email: string };
          await db.sql`DELETE FROM ub.verifications WHERE identifier = ${`sent:email-login:${email.toLowerCase()}`}`;
        }
      }),
    },
  } satisfies Omit<BetterAuthOptions, 'emailAndPassword'> & {
    emailAndPassword: Partial<BetterAuthOptions['emailAndPassword']>;
  };
}

const refused = (status: ConstructorParameters<typeof APIError>[0], code: string, message: string): APIError =>
  new APIError(status, { code, message });

const SIGNUP_NOT_ALLOWED = ['SIGNUP_NOT_ALLOWED', "This address can't sign up here"] as const;

const passwordTries = (account: string): string => `password-tries:${hashToken(account.toLowerCase())}`;

/**
 * Whose password a request tries: the user's email, however the login names them, so that all their logins count together.
 * Nobody's: the name typed, counted the same, not to tell which have an account. Undefined: no login by password.
 */
export async function passwordLogin(ctx: { path?: string | undefined; body?: unknown; context: AuthContext }): Promise<string | undefined> {
  const field = PASSWORD_LOGINS[ctx.path ?? ''];
  const typed = field && (ctx.body as Record<string, unknown> | undefined)?.[field];
  if (!field || typeof typed !== 'string') return undefined;
  if (field === 'email') return typed;
  // As its plugin writes it in the table: `ADA` is `ada`, unless the project says otherwise (usernameNormalization).
  const value = String((await ctx.context.tables['user']?.fields[field]?.transform?.input?.(typed)) ?? typed);
  const user = await ctx.context.adapter.findOne<User>({ model: 'user', where: [{ field, value }] });
  return user?.email ?? value;
}

/** Better Auth's answer to a login: logged in, or only the address is still to confirm. */
const isRightPassword = (returned: object | undefined): boolean =>
  !!returned && (!(returned instanceof Error) || (returned as APIError).body?.code === 'EMAIL_NOT_VERIFIED');

const usedCode = (userId: string, body: unknown): string => `totp-used:${userId}:${(body as { code: string }).code}`;

async function backupCodesLeft(ctx: GenericEndpointContext, userId: string): Promise<number> {
  const plugin = ctx.context.getPlugin('two-factor') as unknown as {
    endpoints: { viewBackupCodes(input: object): Promise<{ backupCodes: string[] }> };
  };
  const { backupCodes } = await plugin.endpoints.viewBackupCodes({ body: { userId }, context: ctx.context });
  return backupCodes.length;
}

/** Two-factor changes ask for the password (Better Auth); a user without one must have logged in less than a day ago. */
async function requireRecentLogin(ctx: GenericEndpointContext, { user, session }: RequestSession): Promise<void> {
  const account = await ctx.context.internalAdapter.findCredentialAccount(user.id);
  if (account?.password) return;
  if (Date.now() - new Date(session.createdAt).getTime() > FRESH_SESSION_SECONDS * 1000) {
    throw refused('FORBIDDEN', 'SESSION_NOT_FRESH', 'Log in again to change two-factor authentication');
  }
}
