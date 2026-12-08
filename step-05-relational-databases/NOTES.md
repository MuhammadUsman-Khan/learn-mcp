Live MCP URL: https://learn-mcp-step-05.muhammadusman-khan.workers.dev/mcp

# Step 05: Relational databases and normal forms with Neon

The step 4 sign-in server, now answering questions from a sales database in Neon. D1 still holds sign-in data only. The KV notes tools, resources and prompt are gone. The URL above works only after the setup under "Deploy".

| Tool | What it does |
| --- | --- |
| `describe_schema` | Tables, columns, keys and constraints. No rows |
| `answer_business_question` | One of ten fixed questions, optionally for one month |
| `compare_designs` | The same question asked of the spreadsheet and of the 3NF tables |
| `list_company_members` | From step 4, admins only |

All are read-only, and none takes a company, a user or SQL. The company comes from the verified token.

## Run and test

```bash
npm install
cp .dev.vars.example .dev.vars     # random secret, and a dev-branch or local DATABASE_URL
npm run db:migrate:local           # sign-in tables (D1)
npm run typecheck
npm test                           # starts its own temporary Postgres, then deletes it
npm run dev                        # http://localhost:8787/mcp
```

`npm test` needs no Postgres install: `embedded-postgres` downloads one with `npm install`. To test against another server instead, set `TEST_DATABASE_URL`; the run creates a new database there and drops it.

## Deploy

1. In Neon, create a project, a branch `step-05`, and a dev branch from it.
2. Copy `.env.neon.example` to `.env.neon` and paste the `step-05` connection string (direct, not pooled). Git ignores this file.
3. Run:

```bash
npm run db:neon:migrate
npx wrangler d1 create learn-mcp-step-05-auth      # put the database_id in wrangler.jsonc
npm run db:migrate
npm run deploy
npx wrangler secret bulk .env.neon                 # sets DATABASE_URL
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

4. Open `/company` on the deployed site and create your account (and a company if you want one).
5. Find your company's id, then copy the sample data into it:

```bash
npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
npm run db:neon:seed -- <company id>                          # the Karachi wholesaler
npm run db:neon:seed -- <another id> --from demo-lahore       # optional second company
```

Seeding is refused if the company already has sales data.

## Tables, rows and keys

A **table** holds one kind of thing (`customers`), and each **row** is one of them. A **primary key** identifies a row: `(org_id, customer_id)`. A **foreign key** points at a row in another table: `orders (org_id, customer_id)` must match a customer of the same company. One customer has many orders (one-to-many). Orders and products are many-to-many, joined through `order_items`.

## The flat spreadsheet and its anomalies

`001_flat_sales.sql` loads a year of invented sales (December 2025 to November 2026) for two demo companies, `demo-karachi` and `demo-lahore`: one row per order line, every cell text.

Run these in the Neon SQL editor, and predict each result first.

```sql
-- Update anomaly: one customer, two cities and two spellings.
SELECT customer_name, customer_city, count(*), min(order_date), max(order_date)
FROM staging.flat_sales
WHERE org_id = 'demo-karachi' AND customer_email = 'orders@alnoor.example'
GROUP BY 1, 2 ORDER BY 4;

-- Insert anomaly: a new product with no sale cannot be added. This fails.
INSERT INTO staging.flat_sales (org_id, row_no, product_name) VALUES ('demo-karachi', 9999, 'Green Tea');

-- Delete anomaly: cancel this customer's only order and the customer is gone. Rolled back.
BEGIN;
DELETE FROM staging.flat_sales WHERE org_id = 'demo-karachi' AND order_no = 'KHI-1025';
SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo-karachi' AND customer_email = 'thar@minimarket.example';
ROLLBACK;
```

## 1NF, 2NF and 3NF

**1NF: one value per cell, no repeating groups** (`002`). Broken by `product_name`, `category_name`, `unit_price` and `quantity` in rows such as `White Sugar 50 kg; Cooking Oil 5 L`. The migration splits them into one row per product, with real types. The key is now `(org_id, order_no, product_name)`.

**2NF: every column depends on the whole key** (`003`). `order_date` and the three `customer_*` columns depend on `order_no` alone. `category_name` depends on `product_name` alone. They move to `orders_2nf` and `products_2nf`. `quantity` and `unit_price` depend on both, so they stay on the line.

**3NF: no column depends on another non-key column** (`004`). In `orders_2nf`, name and city depend on `customer_email`, not on the order, so customers get their own table. Categories get one too. The result is `customers`, `categories`, `products`, `orders` and `order_items`.

Where the spreadsheet disagreed with itself, the migration had to choose: the name is the spelling used most often, and the city is the one used most in the customer's latest four orders.

**A copy on purpose.** `order_items.unit_price` records what was charged. `products.list_price` is the price today. Without the copy, a price rise would change last year's revenue.

```mermaid
erDiagram
  customers ||--o{ orders : places
  orders ||--o{ order_items : contains
  products ||--o{ order_items : "sold as"
  categories ||--o{ products : groups
  customers {
    text org_id PK
    bigint customer_id PK
    text email UK "unique per company"
    text name
    text city
  }
  categories {
    text org_id PK
    bigint category_id PK
    text name UK "unique per company"
  }
  products {
    text org_id PK, FK
    bigint product_id PK
    bigint category_id FK
    text name UK "unique per company"
    numeric list_price
  }
  orders {
    text org_id PK, FK
    bigint order_id PK
    text order_no UK "unique per company"
    bigint customer_id FK
    date order_date
  }
  order_items {
    text org_id PK, FK
    bigint order_id PK, FK
    bigint product_id PK, FK
    integer quantity
    numeric unit_price "price charged"
  }
```

## Try in Claude and ChatGPT

The expected figures are for a company seeded from `demo-karachi`.

1. "Explain how my sales database is designed. Why is it split into these tables?"
2. "Who bought the most in November 2026?" (Quetta Retail House, PKR 170,720)
3. "Show revenue by month for the last three months." (November 464,310; October 398,980; September 391,990)
4. "What are my top three products by revenue?" (White Sugar 50 kg first, PKR 1,796,000)
5. "Why did the old spreadsheet give Al-Noor Traders two different cities?" (Karachi, then Lahore, with a stale Karachi row after the move)
6. "Does the old spreadsheet's total revenue match the database?" (5,101,500 against 5,420,140)

`claude.png` and `chatgpt.png` must each show the model explaining the schema and answering a business question.

## Choices

- **node-postgres (`pg`)**, the driver Neon recommends with Hyperdrive, so step 6 changes the address and not the code.
- **A small migration runner** (`db/migrate.ts`): numbered files, each applied once in its own transaction and recorded in `schema_migrations`. No migration library is needed, and every statement is plain SQL you can read.
- **One connection per tool call**, in a read-only transaction with a 10 second limit.
- **The company is in every key and every query.** The database itself refuses a row that points at another company's row.
- **A real database in tests**, because a mock cannot catch a wrong SQL statement.
- **The OAuth scope is now `sales`** instead of `notes`.
- **Amounts are PKR.**
- **Removing a member deletes their refresh tokens and consent for that company**, so a new invitation means connecting again.
- **Admins can cancel a pending invitation** on `/company`.
- **A new company takes a name and a slug of up to 64 characters.** A logo or metadata is refused.

## Known limits

- **No row-level security yet.** Company scoping is the `org_id` condition in each query (tested). Step 6 adds the database's own enforcement.
- **The Worker connects as the database owner.** The read-only transaction stops accidental writes, but a restricted role comes in step 6.
- Each tool call opens a new connection to Neon, so the first answer can be slow (more so if the branch is asleep).
- There are no tools to add sales. The data is what you seed.
- An access token lasts one hour. Removal ends it, but if the person is invited back within that hour, it works again.
- Anyone can create an account (as in step 4). A new company has no sales data until you seed it.
- Password hashing uses more CPU than the free Workers plan's 10 ms limit (see step 4).

## Reflection

- What I learned: I learned why sales data is split into separate tables instead of one big spreadsheet.
- What was hard and how I got past it: The database words like "normal form" were new to me, so I compared the answers with the old spreadsheet example.
- What I will learn next on my own: I want to learn how to write a SQL query that joins two tables.
