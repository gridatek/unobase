# Unobase: the repository

For using Unobase, start with the [README](../../README.md). This page is the repository's: what is in it, how it is tested, how to run its examples. Paths and commands are from the repository's root.

Unobase is the PostgreSQL-first backend framework for Node.js. This repository contains the shared packages and example applications. Each example has its own Node.js backend and PostgreSQL database.

> Status: 0.x, published on npm (`@unobase/*`), tested end to end in CI: authentication, SQL functions as an API, migrations, storage (private and public files), realtime, background jobs, push notifications, email (with email verification and password reset), roles, OpenAPI with typed client calls, the admin.

## What's in the repository

```text
framework/
  ├── packages/                  The libraries, each an npm package (we update them through new versions)
  │   ├── core/                  The backend library: @unobase/core (settings, database, createUnobase() with the features),
  │   │                          and the framework's SQL (sql/: auth, storage, realtime, jobs, push, email), applied first
  │   ├── auth/ rpc/ storage/ realtime/ jobs/ email/ push/ openapi/ admin/
  │   │                          The backend's features, each a package: @unobase/auth, … (openapi/spec: the OpenAPI
  │   │                          document of the framework's endpoints)
  │   ├── hono/ express/ fastify/ nestjs/
  │   │                          The adapters: the backend in the project's framework, @unobase/hono, …
  │   ├── client/                TypeScript client (@unobase/client), browser + Node
  │   ├── cli/                   The unobase command (@unobase/cli): start, run and grow a project's unobase/ folder
  │   ├── nx/                    The Nx plugin (@unobase/nx)
  │   └── testing/               The framework's test helpers (@unobase/testing, never published)
projects/demo/                   Example project built with Unobase (a folder; each part is an Nx project)
  ├── unobase/                    Unobase configuration and SQL in one Nx project:
  │   ├── db/                    the project's SQL: migrations (with their policies), functions, seeds
  │   ├── emails/                the emails' HTML
  │   │   └── translations/      app and email texts, one file per locale
  │   ├── keycloak/              the demo's Keycloak realm (unobase compose --profile keycloak)
  │   ├── unobase.yaml           the app's settings, every environment's
  │   └── unobase-local.yaml     what differs on this machine (ports, local accounts)
  ├── backend/                   The backend app (Hono), with @unobase/core and the features, and its
  │                              config.yaml (settings and templates) and translations/ (from unobase build)
  ├── frontend/                  Angular app
  └── e2e/                       Playwright API, client + browser tests
projects/accounts/               The company's login server (an example of apps built together, docs/contributing/limits.md)
projects/shop/                   One of the company's apps, logging in on accounts: products, orders, its admins
projects/helpdesk/               Another app logging in on accounts: tickets, realtime channels, its agents (backend in Fastify)
projects/partner/                An app of another company, allowed by each user on accounts' consent page (backend in Express)
projects/company-e2e/            Playwright tests of them together
projects/react/                  A TanStack Start app with Better Auth UI's login, settings, organization and admin pages, unchanged
projects/dashboard/              The dashboard of a project and its environments, in Angular with semantic components
projects/meta-dashboard/         The dashboards of several projects on one page, logging in on accounts
projects/game/                   A game in plain TypeScript: guests play, anyone watches, the backend checks each move
projects/blog/                   A blog in Angular, rendered on the server (SSR): its pages and its API are one Node.js app
projects/blog-react/             The same blog in React, rendered on the server by TanStack Start
website/                         unobase.dev: the home page and these docs, prerendered (Angular)
```

## Tests

Tests run in **GitHub Actions** on every push and pull request ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)):

- **TypeScript:** builds and typechecks every project, its tests too.
- **Backend:** every project's unit tests, and integration tests (the migration checksums, endpoints, S3) against a real PostgreSQL migrated by the Flyway image and a real RustFS.
- **E2E:** the services in Docker, the backend and the built frontend on the runner, then Playwright API, client and browser tests, with local storage and with S3 (2 jobs); external mode with Keycloak.
- **Company apps:** `accounts`, `shop`, `helpdesk`, `partner` and `meta-dashboard`, each its own stack, then the browser through them: login on the login server, orders and their emails, a product picture, live order status, a role given with an app's admin routes, back-channel logout, the dashboards of the shop and the helpdesk, and the page that lists them.
- **React:** `projects/react`, its backend and built frontend: Better Auth UI's pages in the browser, on Unobase's endpoints.
- **Dashboard:** `projects/dashboard`, the same way: its environments, its pages, the login and the user's own account.
- **Game:** `projects/game`, the same way: its players and its visitors in several browsers, and players who cheat.
- **Blogs:** `projects/blog` and `projects/blog-react`, each its one server: its pages without JavaScript, then in the browser, its API, accounts, those an admin makes for the team, and writing, changing and deleting a post.
- **New project:** `unobase init`, its services in Docker and a builder's backend on the runner; signup, login, and a migration and function added with `unobase new`.
- **Standalone project:** the npm packages as published, from a local registry: the README's quick start, [Your first table](../get-started/first-table.md) and [Frontend and backend apart](../get-started/frontend-and-backend-apart.md), typed word for word (`tools/quick-start.ts`: a change to these pages must still work); the last one's project deployed as [the guides](../deploy/README.md) say, then its backup restored (`tools/deploy-guide.ts`: the same, for them); then a builder's repository outside this one, `unobase init` and a backend on the packages, started, then used.

## Running locally (requires Docker, Node 26+)

```bash
npm ci
npx nx run demo-unobase:up           # = unobase up: PostgreSQL + RustFS + Mailpit in Docker, then migrations (Flyway)
npx nx run demo-backend:serve      # backend-config and unobase build, then the backend on http://localhost:10101
npx nx run demo-frontend:serve     # frontend on http://localhost:10100
```

The example frontends' `public/config.json` is written from their `unobase.yaml` (its app's `config-dir`) by `<project>-unobase:frontend-config`, which their `serve` and `build` run first; it is git-ignored.

After changing SQL files: `npx nx run demo-unobase:migrate`. Every project task is a [`unobase` command](../get-started/cli.md) (`npx unobase help` in `projects/demo/unobase/`); the Nx targets just call it.

## Docs

Every doc, by section: [docs/README.md](../README.md).

## The website

`website/` is unobase.dev, an Angular app prerendered to static pages: the home page, and every doc of `docs/` as a page (`docs/auth/login-server.md` at `/docs/auth/login-server`), plus the README's quick start at `/docs/quick-start`. The docs' sidebar is `docs/README.md`'s sections.

```bash
npx nx serve website         # http://localhost:4300
npx nx build website         # dist/website/browser: the pages, for any static host
npx nx e2e website-e2e       # the site built, prepared for Pages and tested (Playwright): desktop, phones, tablet
```

The tests (`website/e2e/`) run the built site as Cloudflare Pages serves it: every page of the sitemap on a 320 px phone, a Pixel 7 and a tablet (nothing wider than the screen, the header on one line, taps of 24 px at least, the docs menu by touch), and on a desktop the navigation, the anchors, the copy button, the theme and every page's SEO tags; a page with an error in its console fails its test. `E2E_BASE_URL=https://unobase.dev npx playwright test -c website/e2e/playwright.config.ts` runs them against the live site.

A new doc needs two lines: its import in `website/src/app/docs/doc-files.ts`, and its link in `docs/README.md`. The build checks it: a doc missing from either, or a link to a doc or a heading that doesn't exist, fails it with the file and the link.

`docs/` and the README belong to no Nx project, so the build names them in its `inputs` (`website/project.json`). Without that, Nx wouldn't see them change: it would give back an earlier site from its cache, and check nothing. Another file of that kind goes there too, and in the deploy workflow's `paths`.

It is deployed on Cloudflare Pages (the project `unobase`, https://unobase.pages.dev) by `.github/workflows/deploy-website.yml`, on every push to `main` that changes `website/`, `docs/` or the README, once the tests pass. After the build, `node website/tools/pages.ts` writes each page as a file (`docs/quick-start.html`: Pages would serve a folder's `index.html` only behind a redirect to a trailing slash) and the 404 page as `404.html`. By hand: build, that script, then `npx wrangler pages deploy dist/website/browser --project-name unobase --branch main`.
