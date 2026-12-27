import { index, route, type RouteConfig } from '@react-router/dev/routes';

export default [index('posts-page.tsx'), route('posts/:slug', 'post-page.tsx')] satisfies RouteConfig;
