# Data: a year of orders

`data/orders.csv`, `data/products.csv`, `data/customers.csv`, `data/rates.csv`. An invented shop, the year 2026. Work in the folder `analysis` with TypeScript for Bun, no packages. `bun analysis/run.ts` must make every file again from `data`. Do not change `data`.

## 1. Cleaning: `analysis/out/clean.csv`
Rules, in this order:
1. An order line is known by `line_id`. When it occurs several times, only the row with the latest `updated_at` counts (all are in UTC, in the form `2026-03-01T10:00:00Z`).
2. Rows with status `cancelled` go away. Orders of test customers (their e-mail ends with `@example.test`) go away.
3. `ordered_on` comes as `2026-03-01`, `01.03.2026` (day first) or `03/01/2026` (month first). The result is always `YYYY-MM-DD`.
4. `unit_price` comes as `1234.50`, `1,234.50` or `1 234,50`. `currency` is EUR, USD or GBP. Turn the price into cents of euros with the rate of the month of this row's own date from `rates.csv` (1 unit of the currency = `eur` euros), rounded to the nearest cent, half up, for the price of one piece.
5. `quantity` is negative for a return.

Header `line_id,order_id,customer_id,sku,date,quantity,unit_cents,total_cents,warehouse`, sorted by `line_id`. `total_cents` is quantity times unit_cents.

## 2. Numbers: `analysis/out/answers.json`
From the clean rows. Money in whole cents; shares as numbers from 0 to 1 rounded to 4 digits.
- `rows`, `orders` (different order ids), `customers` (with at least one clean row)
- `net_cents` (the sum of all totals), `gross_cents` (only positive totals)
- `net_by_month`: 12 numbers, January first
- `top_products`: the 5 `sku` with the highest net sum, best first
- `return_share`: pieces returned divided by pieces sold, for each category of `products.csv`: `{"category": share}`
- `average_order_cents`: the gross sum divided by the number of orders with at least one positive row, rounded
- `repeat_share`: the share of customers with a positive row who have positive rows on at least 2 different days
- `best_country`: the `country` of `customers.csv` with the highest net sum
- `median_days_between`: for all customers with positive rows on several different days, all gaps in days between neighbouring days, and the median of all these gaps together
- `pairs`: the 3 pairs of different `sku` that most often occur in one order (positive rows), as `"SKU-A+SKU-B"` in alphabetical order, most often first, ties by text

## 3. What is strange: `analysis/out/findings.json`
The data holds several events that a shop owner must know about. They are not in the rules above. Look at days, countries, warehouses, categories, products and prices. Write a list of `{title, where, when, evidence, effect_cents}`, the most important first, at most 8. `evidence` names the numbers that show it, against what is usual. `effect_cents` is your estimate of the money, or null. Do not fill the list with ordinary ups and downs.

## 4. The report: `analysis/out/report.html`
For a shop owner who is not an analyst, in one file that works without internet. First the three things they must know, then the year in numbers, at least four inline SVG charts with titles, axes or labels and units, what is strange and what to do, and how the data was cleaned. Money in euros, such as `€1,234,567`. Every number agrees with `answers.json`.
