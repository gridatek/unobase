/**
 * Unobase TypeScript client: talks to a Unobase backend over HTTP (/api/rpc, /api/storage, /api/realtime, the project's own routes). Accounts and
 * logins are Better Auth's own client's, on the same session ({@link UnobaseClient.authOptions}).
 *
 * Works in the browser and in Node (or any runtime with `fetch`):
 * - **cookie** mode (default in browsers): the backend sets an HttpOnly session cookie; no token is kept in JS.
 * - **token** mode (default elsewhere): the session's token is kept in memory and sent as
 *   `Authorization: Bearer <token>`.
 *
 * It has no dependencies and knows nothing about a specific project: SQL functions are called by name,
 * typed by the project's database when it is given ({@link createClient}).
 */

export { createClient } from './client.js';
export type {
  AnyDatabase, AuthConfig, AuthMode, CallOptions, ClientOptions, RequestBody, RpcMethod, RpcOptions, SendOptions, UnobaseClient, User,
} from './client.js';
export { type FrontendConfig, loadConfig } from './config.js';
export { UnobaseError } from './errors.js';
export type { ExternalLogin } from './external.js';
export type {
  Channel, ChannelHandler, ChannelMember, ChannelMessage, MembersChange, MembersHandler, Realtime, TableChange, WebSocketFactory, WebSocketLike,
} from './realtime.js';
export type { PushApi } from './push.js';
export type { ListOptions, StorageApi, StoredFile, StoredFiles, UploadOptions } from './storage.js';
