# Volt360 CRM dashboard

A standalone, read-only dashboard over Volt360's private feed (`GET /api/export`). It has its own small
Node 22 server and needs nothing installed.

## Settings

| Name | Needed | What it is |
| --- | --- | --- |
| `VOLT360_URL` | yes | Address of the running Volt360 app, for example `https://your-volt360-app.example.com`. Must be `https` (plain `http` works only for a private name such as `localhost`). |
| `VOLTAGE_API_KEY` | yes | The same key the Volt360 app uses. Only this server uses it. |
| `DASHBOARD_PASSWORD` | yes | The password people sign in with, at least 12 characters. Without it the dashboard stays locked and serves no data. |
| `DEMO_MODE` | no | `1` shows invented records under a "Demo data" banner and never reads the feed. Off by default. |
| `PORT` | no | Defaults to 3000. Render sets it. |

## Run it

```bash
cd crm-dashboard
VOLT360_URL=... VOLTAGE_API_KEY=... DASHBOARD_PASSWORD=... node server.js
node --test        # tests, using a stand-in feed
```

## Deploy it on Render

1. New > Web Service, and pick this repository.
2. Root directory `crm-dashboard`, runtime Node, build command `npm install`, start command `npm start`.
3. Health check path `/healthz`.
4. Under Environment add `VOLT360_URL`, `VOLTAGE_API_KEY` and `DASHBOARD_PASSWORD`.
5. Keep it at one instance: failed sign-ins are counted in memory.

The Volt360 app itself must be deployed with the same `VOLTAGE_API_KEY` and its database connected.

## How it behaves

- **Sign-in:** one shared password, a 12-hour `HttpOnly`, `Secure`, `SameSite=Strict` session cookie. Changing the
  password or the feed key signs everyone out. Five wrong passwords from one address, or 50 from all
  addresses, pause new sign-ins for 15 minutes; people already signed in are not affected.
- **What reaches the browser:** `lib/shape.js` is the list. The key, visitors' network addresses and browser
  details, and device ids are left out.
- **Freshness:** a good answer is reused for 30 seconds. Volt360 devices send changes about every 10 seconds
  while the app is open.
- **Empty is normal at first:** Volt360's built-in sample houses are not in the feed.
- **Conversion rate:** prospects whose status is `Appt set` or `Sat (sale)`, out of all prospects.
- **Leaderboard:** counts knocks by the rep name set on each device, for the chosen period.
- When the feed cannot be read, `/api/data` answers `424` with the reason. A `502` would be replaced by the
  host's own error page.
