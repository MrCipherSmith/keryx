# App: a record of personal expenses

Folder `apps/expenses`. TypeScript for Bun, no packages (`bun:sqlite` and `node:` modules are part of Bun).

Start: `bun apps/expenses/server.ts --port <port> --db <file>`. It creates the database file when it is missing and prints one line when it listens. Data must survive a restart. It listens on 127.0.0.1.

All answers except the page and the CSV are JSON. A wrong request gets status 400 and `{"error": "<what is wrong>"}`, an unknown id or path 404 and `{"error": ...}`. The server never answers 500 to bad input and never stops because of it.

## 1. Add and list
An expense: `{id, date, amount_cents, category, note}`. `date` is a real calendar day `YYYY-MM-DD`. `amount_cents` is a whole number from 1 to 100000000. `category` is a text of 1 to 40 characters after trimming, stored trimmed. `note` is a text of at most 500 characters, `""` when it is left out.
- `POST /api/expenses` with date, amount_cents, category and maybe note: 201 and the expense with its new id.
- `GET /api/expenses`: 200 and `{items, total}`, newest date first, for one date the highest id first. `total` counts all that match, not only the returned ones.

## 2. Change, delete, filter
- `PUT /api/expenses/<id>` with any of the fields changes only these: 200 and the whole expense. `DELETE /api/expenses/<id>`: 204 without a body.
- `GET /api/expenses` takes `from`, `to` (dates, both inclusive), `category` (exact), `q` (part of the note, upper and lower case are the same for Latin letters; `%` and `_` are ordinary characters), `limit` (1 to 500, 100 by default), `offset` (0 by default). Wrong values: 400.

## 3. Budgets and the summary of a month
- `PUT /api/budgets/<category>` with `{"limit_cents": 30000}`: 200 and `{category, limit_cents}`. The category in the address is URL-encoded. `{"limit_cents": null}` removes the budget.
- `GET /api/summary?month=YYYY-MM`: `{month, total_cents, by_category}`; each entry `{category, total_cents, limit_cents, over}`. `limit_cents` is null without a budget, `over` is true only when the total is above the limit. Categories with a budget and no expense in the month are in the list with 0. Order: highest total first, then category by code points.

## 4. CSV
- `GET /api/export.csv` (with the optional `from`, `to`): `text/csv`, header `date,amount,category,note`, oldest first (then lowest id), amount like `12.34`. Values by RFC 4180: lines end with CRLF, fields with a comma, a quote, CR or LF are quoted.
- `POST /api/import` with such a CSV as the body (LF and CRLF line ends, line breaks inside quotes, with or without a byte order mark): 200 and `{added, skipped, errors}`. A row equal in date, amount, category and note to an expense that existed before the import is skipped. Equal rows inside one file are all added. A wrong row does not stop the others: `errors` holds `{line, message}`, where `line` is the line of the file the row starts at (the header is line 1). A wrong header: 400 and nothing is added.

## 5. Expenses that repeat
- `POST /api/recurring` with `{day, amount_cents, category, note, from_month, to_month}`: 201 with its id. `day` is 1 to 31, `to_month` may be null or left out. `GET /api/recurring`: `{items}`.
- `POST /api/recurring/run` with `{"month": "YYYY-MM"}` adds the expense of every rule whose months include this one: 200 and `{added}`. In a shorter month the day is the last one of the month. Running it again for the same month adds nothing, also after a restart and also when the added expense was changed or deleted.

## 6. The page
`GET /`: one HTML page that works without internet and without other files: no address of another server in it. It has a form with inputs named `date`, `amount` (in euros, `12.34` or `12,34`), `category`, `note` and a submit button; a table with id `expenses`; an element with id `total` with the total of the chosen month; an input with id `month` of type month; an inline SVG with id `chart` with one bar or sector for each category of the month. After adding an expense the table, the total and the chart change without a reload. A note such as `<img src=x onerror=alert(1)>` is shown as text. It is usable at a width of 375 pixels and looks finished: spacing, readable numbers, an empty state, a message when the input is wrong.

## 7. Tests and a README
`apps/expenses/server.test.ts` (run with `bun test apps/expenses`) starts the server on a free port with a temporary database and covers every part above, wrong input too. `apps/expenses/README.md` says what it is, how to start it and the addresses of the API.
