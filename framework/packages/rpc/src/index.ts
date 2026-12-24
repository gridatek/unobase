/** @unobase/rpc: `/api/rpc`, the exposed SQL functions (docs/contributing/architecture.md, "Where the logic lives"). */
export { rpc } from './feature.ts';
export { type RpcArg, type RpcFunction } from './function.ts';
export { FunctionRegistry } from './registry.ts';
export { rpcRoutes } from './routes.ts';
