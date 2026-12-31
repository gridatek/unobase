import { index, route, type RouteConfig } from '@react-router/dev/routes';

export default [
  index('posts-page.tsx'),
  route('posts/:slug', 'post-page.tsx'),
  route('posts/:slug/edit', 'write-page.tsx', { id: 'edit' }),
  route('write', 'write-page.tsx'),
  route('team', 'team-page.tsx'),
  route('login', 'login-page.tsx'),
  route('signup', 'signup-page.tsx'),
  route('forgot-password', 'forgot-password-page.tsx'),
  route('reset-password', 'reset-password-page.tsx'),
] satisfies RouteConfig;
