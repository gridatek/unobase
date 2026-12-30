# Translations

**One rule: one template, and one file of texts per locale.** Your app says which locale its user has, Unobase keeps it with the user, and the [authentication emails](email.md#authentication-email-templates) are sent in it.

| What | Who translates it |
|---|---|
| Your pages | Your app, with the library you like (i18next, Angular's own…) |
| Errors | Your app, from the error's [`code`](../get-started/client.md): it doesn't change, the message is in English |
| Emails | The backend, with the files below: nobody has the app open when they are sent |

A locale is a language, with its region if you want: `fr`, `fr-CA`.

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

## The emails

```text
unobase/
├── unobase.yaml
├── emails/                the templates, once
│   └── verification.html
└── translations/          the texts, one file per locale
    ├── en.json
    └── fr.json
```

`{{ t.button }}` in a template is the email's text of that name, in the user's locale:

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
  "verification": {
    "subject": "Confirmez votre adresse",
    "intro": "Confirmez que {{ to }} est bien votre adresse.",
    "button": "Confirmer mon adresse"
  }
}
```

```yaml
# unobase/unobase.yaml
email:
  templates:
    verification:
      subject: "{{ t.subject }}"
      text: "{{ t.intro }} {{ link }}"
      html-file: emails/verification.html
```

- **To add a language,** add its file, e.g. `translations/es.json`: the templates don't change. Then run `npx unobase backend-config` and restart the backend.
- **The names are yours**, under each email's name in [the list](email.md#authentication-email-templates). A text can use that email's variables (`{{ to }}`, `{{ code }}`…), except in the subject. It is text, not HTML: `<b>` shows as `<b>`.
- **A missing text stops `unobase backend-config`**, with its name: `translations/fr.json: verification.button is missing`. So no email is half in one language: with `{{ t.… }}`, the `subject` and the `text` are required too, as the built-in ones are in English.
- **A region's file has only what differs:** `fr-CA.json` with one text takes the others from `fr.json`.
- **Which file:** the user's locale (`fr-CA`), else its language (`fr`), else `default-locale`. `{{ locale }}` is the one used.
- **A login code asked without an account** is in the browser's language: nobody could say another one yet.
- **An email without a template** is Unobase's own, in English.

**In SQL,** [`ub.auth_email`](../auth/authentication.md#email-texts) gets the user's locale: `details ->> 'locale'`, null if your app never said.

**Your own emails** (`ub.send_email`) take finished texts: choose them with `ub.user_locale()`.

```sql
PERFORM ub.send_email_to_user(
    project.owner_id,
    CASE ub.user_locale(project.owner_id) WHEN 'fr' THEN 'Votre projet est prêt' ELSE 'Your project is ready' END,
    '…');
```

**In the demo:** the verification email, in English and in French ([`unobase/translations`](https://github.com/gridatek/unobase/tree/main/projects/demo/unobase/translations)). Its signup sends the browser's locale.
