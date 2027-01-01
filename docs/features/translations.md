# Translations

**One word everywhere, the `locale`:** a language, with its region if you want (`fr`, `fr-CA`). Your app says which one it wants, and nothing is guessed.

| What | Who writes the texts | Where they are |
|---|---|---|
| Your app's pages | You | In your app, with the library you like (i18next, Angular's own…) |
| Errors | You | In your app, by the error's [`code`](../get-started/client.md): it doesn't change, the message is in English |
| [Emails](#the-emails) | You | On the server, in `emails/translations/`, one file per locale: nobody has the app open when they are sent |
| [Pages your server writes](#pages-from-a-template-engine), with a template engine | You | On the server, in `emails/translations/` too |
| [Content](#content-a-blog-in-several-languages): a blog's posts, a shop's products | Your users, while the app runs | In the database, one row per locale |

## The app's locale

```yaml
# unobase/unobase.yaml
project: shop
default-locale: en   # when a user has no locale
```

The emails use it, and your frontend gets it: `defaultLocale` in [`config.json`](../get-started/client.md#runtime-configuration-configjson).

## The user's locale

Your app says it, at signup or later:

```ts
await authClient.signUp.email({ email, password, name, locale: 'fr' });
await authClient.signIn.emailOtp({ email, otp, locale: 'fr' }); // a login code that makes the account
await authClient.updateUser({ locale: 'fr-CA' }); // from the settings page, or after a provider's login; null: none
```

- **Nothing is guessed:** a user whose app never said it has none, and gets the default. To start with the browser's, your app sends `locale: navigator.language`.
- **Something else than a locale** (`french!`, `fr_FR`) is refused: `400`. One you have no file for is kept: it counts the day you add the file.
- **To read it:** `session.user.locale` in your app. On the server, for any user:

```sql
ub.user_locale(user_id)      -- 'fr', or null if your app never said
```

```ts
await ub.userLocale(userId); // the same in Node
```

In TypeScript, tell Better Auth's client about the field, with [its own plugin](https://better-auth.com/docs/concepts/typescript#inferring-additional-fields-on-client):

```ts
import { inferAdditionalFields } from 'better-auth/client/plugins';

export const authClient = createAuthClient({
  ...client.authOptions,
  plugins: [inferAdditionalFields({ user: { locale: { type: 'string', required: false } } })],
});
```

## Reuse the folder in your app

Run `npx unobase build` in `unobase/`. It copies the entire `emails/translations/` folder to `translations/`, beside the backend’s [`config.yaml`](../get-started/backend.md#its-emails-and-translations), preserving file names, subfolders and file contents. Your app can use the JSON directly, with or without email templates.

For example, from `backend/src/main.ts` you can read the original French texts with Node.

```ts
import { readFile } from 'node:fs/promises';

const french = JSON.parse(await readFile(new URL('../translations/fr.json', import.meta.url), 'utf8'));
```

Unobase checks the top-level `<locale>.json` files. Put files for another library in a subfolder such as `emails/translations/client/` to use that library’s own format. Edit the source folder in `unobase/` and rebuild to refresh the copies.

## The emails

```text
unobase/
├── unobase.yaml
└── emails/
    ├── verification.html      the templates, once
    └── translations/          the texts, one file per locale
        ├── en.json
        └── fr.json
```

`{{ t.button }}` in a template is the email's text of that name, in the user's locale. Each email's texts are where `unobase.yaml` has its template, `email.built-in.ub-verification`:

```html
<!-- unobase/emails/verification.html -->
<html lang="{{ locale }}">
  <h1>{{ t.subject }}</h1>
  <p>{{ t.intro }}</p>
  <a href="{{ link }}">{{ t.button }}</a>
</html>
```

```json
{
  "email": {
    "built-in": {
      "ub-verification": {
        "subject": "Confirmez votre adresse",
        "intro": "Confirmez que {{ to }} est bien votre adresse.",
        "button": "Confirmer mon adresse"
      }
    }
  }
}
```

```yaml
# unobase/unobase.yaml
email:
  built-in:
    ub-verification:
      subject: "{{ t.subject }}"
      text: "{{ t.intro }} {{ link }}"
      html-file: emails/verification.html
```

- **To add a language,** add its file, e.g. `emails/translations/es.json`. Run `npx unobase build` and restart the backend. When you first add the folder, run `npx unobase backend-config` too so that `config.yaml` names it.
- **The texts' names are yours** (`intro`, `button`), under [the email's](email.md#built-in-emails). [The email that an app uses instead](email.md#a-different-email-for-each-app) has its own, under `email.custom`. A text can use that email's variables (`{{ to }}`, `{{ code }}`…), except in the subject. It is text, not HTML: `<b>` shows as `<b>`.
- **Each file has the same texts.** One that is missing stops `unobase build`, with its name: `emails/translations/fr.json: email.built-in.ub-verification.button is missing`. So no email is half in one language: with `{{ t.… }}`, the `subject` and the `text` are required too, as the built-in ones are in English.
- **A region's file has only what differs:** `fr-CA.json` with one text takes the others from `fr.json`.
- **Which file:** the user's locale (`fr-CA`), else its language (`fr`), else `default-locale`. `{{ locale }}` is the one used.
- **A login code asked without an account** is in the browser's language: nobody could say another one yet.
- **A built-in email without a template** has its default text, in English.

**In SQL,** [`ub.auth_email`](../auth/authentication.md#email-texts) gets the user's locale: `details ->> 'locale'`, null if your app never said.

**Your custom emails** work the same: [a template under a name of yours](email.md#custom-emails) in `email.custom`, its texts there too in each file: `email.custom.project-ready`. `ub.sendTemplateToUser` (in SQL, `ub.send_template_to_user`) writes it in the user's locale:

```yaml
email:
  custom:
    project-ready:
      subject: '{{ t.subject }}'      # "{{ project }} is ready": a value may be in a text too
      text: '{{ t.body }}'
```

```ts
await ub.sendTemplateToUser(ownerId, 'project-ready', { project: 'Website' });
```

For an email that another renderer writes, [`ub.texts('email.custom.project-ready', locale)`](#pages-from-a-template-engine) gives its texts in Node.

## Pages from a template engine

Your server may write its pages itself, with Handlebars, Nunjucks, EJS… It works as the emails: one template per page, and its texts in the same files, under a name of yours, next to `email`.

```json
{
  "home": {
    "title": "Bienvenue {{ name }}",
    "empty": "Aucun article"
  }
}
```

```html
<!-- backend/views/home.html, for Handlebars -->
<html lang="{{ t.locale }}">
  <h1>{{ t.title }}</h1>
  {{#each posts}}<h2>{{ title }}</h2>{{else}}<p>{{ t.empty }}</p>{{/each}}
</html>
```

```ts
const home = Handlebars.compile(await readFile('views/home.html', 'utf8'));

app.get('/:locale/home', async (c) => {
  const t = ub.texts('home', c.req.param('locale'), { name: ub.getCurrentUser()?.name ?? '' });
  const posts = await ub.db.fn.list_posts({ locale: t.locale });
  return c.html(home({ t, posts }));
});
```

- **`ub.texts(name, locale, values)`** gives the texts in the closest locale, as for the emails, and `t.locale` is the one used. Without a locale (`null`), it is `default-locale`. It works everywhere in Node: a route, a job.
- **The locale comes from the page's address.** For one without it (`/`), redirect: to `ub.userLocale(user.id)` for a logged-in user, else to `ub.config.defaultLocale`.
- **Visitors** need the page in [`publicRoutes`](../get-started/backend.md#your-routes-publicroutes): `['/:locale/home']`.
- **They are texts, not HTML:** let your engine escape them (`{{ t.title }}`, never `{{{ t.title }}}`; `<%= t.title %>` in EJS). A value may come from a user.
- **A value you don't give** shows as written, `{{ name }}`.
- **Errors too:** a form your server answers can have its messages under `errors`, by `code`: `ub.texts('errors', locale)[code]`.

## Content: a blog in several languages

An author adds a post without a deployment, so its texts are in the database: a table for the post, another for its texts, **one row per locale**.

```sql
-- unobase/db/migrations/V1__create_posts.sql
CREATE TABLE public.posts (
    id           uuid        PRIMARY KEY DEFAULT uuidv7(),
    locale       text        NOT NULL, -- the one it was written in
    published_at timestamptz           -- null: a draft
);

CREATE TABLE public.post_translations (
    post_id uuid NOT NULL REFERENCES public.posts (id) ON DELETE CASCADE,
    locale  text NOT NULL, -- 'en', 'fr', 'fr-CA'
    title   text NOT NULL,
    body    text NOT NULL,
    PRIMARY KEY (post_id, locale)
);

ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;
CREATE POLICY published ON public.posts FOR SELECT USING (published_at <= now());
-- The texts of the posts that the reader may see.
ALTER TABLE public.post_translations ENABLE ROW LEVEL SECURITY;
CREATE POLICY of_a_post ON public.post_translations FOR SELECT
    USING (EXISTS (SELECT FROM public.posts p WHERE p.id = post_id));
```

The app asks for a locale, and gets the closest one: `fr-CA`, else `fr`, else **the post's own**. Not `default-locale`: a post written in French may have no English version.

```sql
-- unobase/db/functions/R__2_010_get_post.sql
CREATE OR REPLACE FUNCTION fn.get_post(post_id uuid, locale text)
RETURNS SETOF public.post_translations
LANGUAGE sql
STABLE
AS $$
    SELECT t.*
    FROM public.posts p
    JOIN public.post_translations t ON t.post_id = p.id
    -- 'fr-CA-' starts with 'fr-CA-' and with 'fr-'.
    CROSS JOIN LATERAL (SELECT starts_with(get_post.locale || '-', t.locale || '-') AS asked) c
    WHERE p.id = get_post.post_id AND (c.asked OR t.locale = p.locale)
    ORDER BY c.asked DESC, length(t.locale) DESC
    LIMIT 1
$$;

COMMENT ON FUNCTION fn.get_post(uuid, text) IS 'A post in this locale, or the closest one it has.
@public';
```

```ts
const [post] = await client.rpc('get_post', { post_id: id, locale: 'fr-CA' }); // undefined: no such post
post.locale; // 'fr': the one you got, for <article lang="fr">
```

- **A new language is a new row:** no migration, as a column per language (`title_fr`) would need.
- **The locale is in the page's address** (`/fr/posts/…`): a visitor has no account, and search engines find each language. For a logged-in user, your app can start with `session.user.locale`.
- **For a list,** the same query with `SELECT DISTINCT ON (p.id) t.*`, `p.id` first in the `ORDER BY`, and neither the `LIMIT` nor the post's id: one row per post.
- **What isn't a text stays in the first table** (a price, a picture, the author): it is the same in every language.

## In the demo

The verification email, in English and in French ([`unobase/translations`](https://github.com/gridatek/unobase/tree/main/projects/demo/unobase/translations)). The signup sends the browser's locale.
