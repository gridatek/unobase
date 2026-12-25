/**
 * The login providers an app turns on with an OAuth client (docs/auth/social-login.md, "Providers"): every one of Better
 * Auth's. The settings (`auth.providers.<id>.*`), the backend and the login buttons come from this table. Not here: Apple
 * (a key instead of a secret) and `oidc` (any OpenID Connect provider).
 */

/** A setting of one provider, besides its `client-id` and `client-secret`. */
interface ProviderSetting {
  /** In its settings, e.g. `user-pool-id`: `userPoolId` in {@link LoginProviders}. */
  key: string;
  description: string;
  values?: readonly string[];
  /** Not required: not written means the provider's usual. */
  optional?: true;
}

export interface OAuthProvider {
  /** The login button's label. */
  name: string;
  settings?: readonly ProviderSetting[];
}

/** By id, in the order of the login buttons: the well-known ones, then by name. */
export const OAUTH_PROVIDERS = {
  google: { name: 'Google' },
  microsoft: {
    name: 'Microsoft',
    settings: [{ key: 'tenant', description: 'common, consumers, organizations or a tenant id.' }],
  },
  github: { name: 'GitHub' },
  facebook: { name: 'Facebook' },
  cognito: {
    name: 'Amazon Cognito',
    settings: [
      { key: 'domain', description: "the user pool's domain, e.g. shop.auth.eu-west-1.amazoncognito.com." },
      { key: 'region', description: "the user pool's region, e.g. eu-west-1." },
      { key: 'user-pool-id', description: "the user pool's id." },
    ],
  },
  atlassian: { name: 'Atlassian' },
  cloudflare: { name: 'Cloudflare' },
  discord: { name: 'Discord' },
  dropbox: { name: 'Dropbox' },
  figma: { name: 'Figma' },
  gitlab: {
    name: 'GitLab',
    settings: [
      { key: 'issuer', description: 'your own GitLab, e.g. https://git.example.com. Not written: gitlab.com.', optional: true },
    ],
  },
  huggingface: { name: 'Hugging Face' },
  kakao: { name: 'Kakao' },
  kick: { name: 'Kick' },
  line: { name: 'LINE' },
  linear: { name: 'Linear' },
  linkedin: { name: 'LinkedIn' },
  naver: { name: 'Naver' },
  notion: { name: 'Notion' },
  paybin: { name: 'Paybin' },
  paypal: {
    name: 'PayPal',
    settings: [{ key: 'environment', description: "PayPal's test accounts, or the real ones.", values: ['sandbox', 'live'] }],
  },
  polar: { name: 'Polar' },
  railway: { name: 'Railway' },
  reddit: { name: 'Reddit' },
  roblox: { name: 'Roblox' },
  salesforce: {
    name: 'Salesforce',
    settings: [
      { key: 'environment', description: "Salesforce's test accounts, or the real ones.", values: ['sandbox', 'production'] },
    ],
  },
  slack: { name: 'Slack' },
  spotify: { name: 'Spotify' },
  tiktok: { name: 'TikTok' },
  twitch: { name: 'Twitch' },
  twitter: { name: 'X' },
  vercel: { name: 'Vercel' },
  vk: { name: 'VK' },
  wechat: { name: 'WeChat' },
  zoom: { name: 'Zoom' },
} as const satisfies Record<string, OAuthProvider>;

export type OAuthProviderId = keyof typeof OAUTH_PROVIDERS;

/** The table's rows, typed alike. */
export const oauthProviders = (): [OAuthProviderId, OAuthProvider][] =>
  Object.entries(OAUTH_PROVIDERS) as [OAuthProviderId, OAuthProvider][];

/** A setting's name in the code: `user-pool-id` is `userPoolId`. */
export const settingName = (key: string): string => key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** A provider's OAuth application: from its console. */
interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** The login providers that are on (docs/auth/social-login.md). */
export interface LoginProviders extends Partial<Record<OAuthProviderId, OAuthClient>> {
  /** `tenant`: `common`, `consumers`, `organizations` or a tenant id. */
  microsoft?: OAuthClient & { tenant: string };
  cognito?: OAuthClient & { domain: string; region: string; userPoolId: string };
  /** `issuer`: the project's own GitLab. */
  gitlab?: OAuthClient & { issuer?: string };
  paypal?: OAuthClient & { environment: 'sandbox' | 'live' };
  salesforce?: OAuthClient & { environment: 'sandbox' | 'production' };
  /**
   * Apple's client secret is a JWT the backend signs with this key (`privateKey`: the .p8 file's PEM). `bundleId`: the
   * iPhone app's, which Apple's own dialog there makes its tokens for.
   */
  apple?: { clientId: string; teamId: string; keyId: string; privateKey: string; bundleId?: string };
  /** Any OpenID Connect provider, found from its issuer's discovery document; `name`: the button's label. */
  oidc?: OAuthClient & { issuer: string; name: string };
}
