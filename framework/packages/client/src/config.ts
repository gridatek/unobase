/** A frontend's runtime configuration (`config.json`, docs/deploy/README.md): one build serves every environment. */
export interface FrontendConfig {
  /** This app's name in unobase.yaml (`apps.<name>`, ClientOptions.app). Empty: the project's main frontend. */
  app: string;
  /** The backend's URL, e.g. `https://api.example.com`. Empty: the page's own origin. */
  backendUrl: string;
  /** Where public files are read from (ClientOptions.storageUrl). Empty: from the backend. */
  storageUrl: string;
  /**
   * The project's `default-locale` (docs/features/translations.md), e.g. `en`: for a user who has none, as in the emails.
   * Empty: not written in unobase.yaml.
   */
  defaultLocale: string;
  /**
   * External mode (docs/auth/external-auth.md): this frontend's client at the login server (ClientOptions.authClientId), when
   * it isn't the backend's. Empty: the backend's.
   */
  authClientId: string;
  /** Unobase's dev mode (UB_DEV_MODE), as `unobase frontend-config` found it: for the app's own dev tools. Default false. */
  devMode: boolean;
}

/**
 * Reads the frontend's `config.json` before the app starts, at the site's root, or where the page's `<base href>` says the
 * app is, whichever of its pages is opened: `createClient(await loadConfig())`. An app in a
 * folder without `<base>` gives its address: `loadConfig('/shop/config.json')`. Each deployment writes its own file (a CI
 * step, the Docker image at startup, or by hand), so the same build works everywhere. No file (404, or the HTML page a
 * static host returns instead) means the defaults: the backend on the same origin.
 */
export async function loadConfig(
  url = 'config.json',
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<FrontendConfig> {
  const base = globalThis.document?.querySelector('base[href]') ? document.baseURI : globalThis.location?.origin;
  const response = await fetchFn(base ? new URL(url, base).toString() : url, { cache: 'no-store' });
  const type = response.headers.get('Content-Type') ?? '';
  if (response.status === 404 || (response.ok && type.includes('text/html'))) {
    return { app: '', backendUrl: '', storageUrl: '', defaultLocale: '', authClientId: '', devMode: false };
  }
  if (!response.ok) {
    throw new Error(`Unobase client: ${url}: HTTP ${response.status}`);
  }
  const body = (await response.json()) as Partial<Record<keyof FrontendConfig, unknown>>;
  const text = (key: keyof FrontendConfig): string => {
    const value = body[key] ?? '';
    if (typeof value !== 'string') throw new Error(`Unobase client: ${url}: ${key} must be a string`);
    return value;
  };
  const devMode = body.devMode ?? false;
  if (typeof devMode !== 'boolean') {
    throw new Error(`Unobase client: ${url}: devMode must be true or false`);
  }
  return {
    app: text('app'),
    backendUrl: text('backendUrl'),
    storageUrl: text('storageUrl'),
    defaultLocale: text('defaultLocale'),
    authClientId: text('authClientId'),
    devMode,
  };
}
