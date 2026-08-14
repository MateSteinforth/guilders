<p align="center">
  <img src="apps/docs/public/assets/logo/logo_filled_rounded.png" alt="Guilders" width="80" height="80" />
</p>

<h1 align="center">Guilders</h1>

<p align="center">
  <a href="https://github.com/alinalihassan/Guilders/blob/main/package.json"><img src="https://badgen.net/badge/version/0.1.0/blue" alt="Version" /></a>
  <a href="https://github.com/alinalihassan/Guilders/blob/main/LICENSE"><img src="https://badgen.net/github/license/alinalihassan/Guilders" alt="License" /></a>
</p>

<p align="center">
  Open-source, self-hostable personal finance platform.<br/>
  Track everything — bank accounts, investments, crypto, property — in one place.
</p>

<p align="center">
  <a href="https://guilders.app">Website</a> ·
  <a href="https://dashboard.guilders.app">Dashboard</a> ·
  <a href="https://docs.guilders.app">Docs</a> ·
  <a href="https://api.guilders.app/openapi">API</a>
</p>

---

<p align="center">
  <img src="assets/dashboard-preview.png" alt="Guilders Dashboard" width="1024" />
</p>

> [!WARNING]
> This project is very early in the development phase. Updates may not be backward compatible with previous versions, and you may not be able to migrate your data.
>
> **Focus and polish:** The most polished parts are the **API** and **Dashboard**, followed by **Website** and **Docs**. The **mobile app** is not currently in focus and may be rebuilt from scratch.

## About

Guilders gives you a complete picture of your finances — bank accounts, investments, crypto, property, and more — in a single dashboard. It's fully open-source, privacy-first, and built for Europe and other markets where personal finance tools are limited. Connect banks automatically via open banking, add manual accounts for anything else, chat with an AI advisor, or build your own integrations with the open API and MCP support.

Use the hosted version at [guilders.app](https://guilders.app) or run the maintained applications yourself. Self-hosting automation is still incomplete: the checked-in Compose file provisions PostgreSQL only, not the API or dashboard. See [docs.guilders.app](https://docs.guilders.app) for the current documentation.

## Features

- **Unified net worth** — Assets and liabilities across bank accounts, brokerages, crypto wallets, property, vehicles, credit cards, and loans
- **Automatic syncing** — Connect institutions via SaltEdge (open banking) and SnapTrade (brokerages), with more providers on the way
- **Manual accounts** — Track anything that doesn't have an API: cash, collectibles, real estate
- **Transaction tracking** — Categorize spending with hierarchical, customizable categories
- **Multi-currency** — Native support for any ISO currency with automatic exchange rate updates
- **AI financial advisor** — Chat with an AI that understands your full financial picture
- **MCP server** — Let AI agents (Claude, Cursor, etc.) access or make changes to your financial data
- **Open API** — Full REST API with OpenAPI docs, API key auth, and end-to-end type safety

## Getting Started

### Prerequisites

- [Bun](https://bun.sh) 1.3.9
- [PostgreSQL](https://www.postgresql.org/) (or a [Neon](https://neon.tech) database)
- Docker with the Compose plugin, if you use the included local PostgreSQL service

### Setup

```bash
git clone https://github.com/alinalihassan/Guilders.git
cd Guilders
bun install

cp .env.example .env
openssl rand -hex 32
# Put that generated value in GUILDERS_POSTGRES_PASSWORD in the root .env file.

cp apps/api/.env.example apps/api/.env
# Put the same value in DATABASE_URL and configure the remaining API secrets.
```

### Local PostgreSQL

The repository-root Compose file starts PostgreSQL only. It requires a non-empty
`GUILDERS_POSTGRES_PASSWORD` and publishes the database on `127.0.0.1` by default.

```bash
docker compose config --quiet
docker compose up -d

cd apps/api
bun run db:migrate
bun run db:init
```

`bun run db:migrate` is the authenticated TCP smoke test; the container's `pg_isready`
healthcheck proves readiness only and does not validate the configured password.

Use the same generated password in the root `.env` and in
`apps/api/.env`'s `DATABASE_URL`. The example uses a hexadecimal password so it can be placed
in a URL without additional encoding. Do not commit either `.env` file.

To bind PostgreSQL to a different interface, explicitly set
`GUILDERS_POSTGRES_BIND_ADDRESS` in the root `.env`. Prefer a specific private interface or an SSH/VPN tunnel. Setting it to
`0.0.0.0` exposes PostgreSQL on every IPv4 interface and requires an independently reviewed
firewall, TLS, and access policy.

PostgreSQL initialization variables apply only when the data volume is empty. For an existing
`guilders_postgres_data` volume created with `postgres/postgres`, preserve and back up the
volume, set `GUILDERS_POSTGRES_PASSWORD` to a newly generated value, start the
loopback-bound container, then change the existing `postgres` role password interactively:

```bash
docker exec -it guilders-postgres psql -U postgres -d postgres
\password postgres
\q
```

Update `DATABASE_URL` afterward. Do not use `docker compose down -v` as a credential migration;
it permanently deletes the database volume.

### Run locally

```bash
# API → http://localhost:3000
cd apps/api && bun run dev

# Dashboard → http://localhost:3002
cd apps/dashboard && bun run dev

# Mobile (scan QR with Expo Go)
cd apps/mobile && bun run start
```

## API

The API is fully documented via OpenAPI and supports two authentication methods:

| Method       | Header                          | Use case                                 |
| ------------ | ------------------------------- | ---------------------------------------- |
| Bearer token | `Authorization: Bearer <token>` | Dashboard and mobile app                 |
| API key      | `x-api-key: <key>`              | Scripts, integrations, third-party tools |

Generate an API key from the dashboard settings and start making requests:

```bash
curl https://api.guilders.app/api/account \
  -H "x-api-key: your-api-key"
```

Full reference and more examples at [docs.guilders.app](https://docs.guilders.app) · [OpenAPI](https://api.guilders.app/openapi).

## MCP (Model Context Protocol)

Guilders exposes an MCP server so AI agents can access your financial data with your permission. Use it from Claude, Cursor, or any MCP-compatible client.

**Endpoint:** `https://api.guilders.app/mcp`

Authenticates via OAuth — your AI agent requests access and you approve it through the dashboard. Financial access is explicit: `read` grants the nine read-only tools and `write` grants the twelve create/update/delete tools; `write` does not imply `read`. Missing, malformed, identity-only, or unknown scopes grant no financial tools.

Clients previously authorized without an explicit `read` or `write` grant must authorize again. Dynamically registered clients that relied on the old omitted-scope default may also need to register again before requesting those scopes.

## Build Your Own Integrations

The open API means you can extend Guilders however you like:

- **Custom bank scrapers** — Push accounts and transactions on a schedule
- **Crypto wallet sync** — Read on-chain balances and post them via the API
- **CSV import** — Map statement rows to the transaction format

If your bank or broker isn't supported, build a connector that calls the Guilders API to keep your data up to date. See [docs.guilders.app](https://docs.guilders.app) for guides.

## Contributing

Contributions are welcome: bug fixes, provider integrations, features, and docs.

## License

See [`LICENSE`](LICENSE) for details.
