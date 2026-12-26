# omnitam
Application template that will allow to create other applications out of a standard model and functionalities to add new menus, views and typology of contents as well as database structure under a what you see is what you get model.

## What works today

One app description, in JSON, drives everything: the PostgreSQL table, the list, the form, the menu entry and the rights of each role. The starter app, [`app/starter.json`](app/starter.json), has one content type, Client. There is no visual editor yet: you change the description in a file and publish it with a command.

## Run it

You need [Node.js 24](https://nodejs.org) and [Docker](https://www.docker.com), or your own PostgreSQL 16 or later. The project is developed for PostgreSQL 18.

1. Install the packages: `npm install`
2. Copy `.env.example` to `.env` and replace `change-me` with a password of your own. Git ignores `.env`; never commit it.
3. Start the database: `docker compose up -d --wait`
4. Create the tables and publish the starter app: `npm run db:setup`
5. Create your administrator account. The command prints its password once:
   `npm run user:create -- --email you@example.com --name "Your name"`
6. Build the screens and start the app: `npm run build`, then `npm start`
7. Open http://localhost:3000 and sign in.

## Change the app

[`examples/customer.json`](examples/customer.json) is a changed version of the starter app. It renames Client to Customer, replaces the notes with a date and a yes/no field, and adds an allowed value.

```sh
npm run app:publish -- examples/customer.json         # shows what would change
npm run app:publish -- examples/customer.json --yes   # publishes it
```

If the Notes field holds data, publishing stops and tells you how to confirm that it may be erased. Reload the page to see the new menu, list and form.

To make your own change, copy `app/starter.json`, edit the copy and publish it the same way.

- **`id`** is the permanent identity. Keep it when you rename something, otherwise the old one is removed and a new one is created.
- **`key`** is the name in the database, and **`label`** is the name on screen in each language.
- A field needs a **`type`**: `text`, `long_text`, `email`, `web_address`, `whole_number`, `decimal`, `yes_no`, `date` or `choice`.
- When you add a field, also list its `id` in the `columns` of the list and the `inputs` of the form that should show it.
- When you add a content type, give each role its `rights` on it. A role sees nothing by default.

Publishing happens in one transaction. It stops without changing anything when data would be lost without confirmation, a value does not fit its new type, or a question is unanswered.

Relations, structure fields, database views, tables made outside Omnitam, charts, filters, import and export are part of the design but not built. A description that uses them is refused.

## Develop

- `npm run dev:server` and `npm run dev:web`, in two terminals, reload on each change. Open the address that the second one prints.
- `npm run typecheck` checks the types.
- `npm test` needs its own database, which it erases. Create it once with `docker compose exec db createdb -U omnitam omnitam_test`.
- `npm run e2e` runs the browser test on that same database. Run `npx playwright install chromium` and `npm run build` first.

| Folder | Contents |
| --- | --- |
| `src/shared` | The format of a description and the checks on values, used by the server and the screens |
| `src/server` | Publishing, records, sign-in and the web server |
| `src/web` | The screens |
| `src/cli` | The commands above |

Behind a reverse proxy that handles HTTPS, set `TRUST_PROXY=true`, so that sign-in cookies are marked secure.
