# Integration API

Lets another app's **server** (Voltage) read, create and update approved records here.

- Base address: `https://volt360app-2.vercel.app/api/integration`
- Code: `server/integration-api.js` (requests), `server/integration-schema.js` (approved entities and fields), `server/integration-store.js` (storage)

## Authentication

Every request needs the integration key:

```
Authorization: Bearer <INTEGRATION_API_KEY>
```

`INTEGRATION_API_KEY` is a secret of at least 32 characters. Set it in this app's hosting environment and, with the same value, in the calling app's secrets. It is separate from `VOLTAGE_API_KEY`, which only reads `/api/export`. To replace it, change it in both places and redeploy; the old key stops working at once.

Never put the key in a web page. The API sends no CORS headers and refuses cross-site browser writes, so call it from a backend function.

## Endpoints

| Method and path | Does |
|---|---|
| `GET /` | Lists the approved entities and their fields |
| `GET /{entity}` | Lists records. Query: `limit` (1-200, default 50), `offset`, `externalId` |
| `GET /{entity}/{id}` | Reads one record (URL-encode the id) |
| `POST /{entity}` | Creates a record |
| `PATCH /{entity}/{id}` | Changes the fields sent; `null` clears an optional field. `qual` and `consultation` are replaced whole |
| `GET /logs` | Newest changes and failures. Query: `limit` |
| `GET /sync`, `POST /sync`, `POST /sync/test` | The sync with the primary app, see [primary-app-sync.md](primary-app-sync.md) |

There is no delete.

## Approved entities and fields

| Entity | Required to create | Optional | Read only |
|---|---|---|---|
| `prospects` | `customerName`, `locationAddress` | `ownerName`, `phone`, `email`, `lat`, `lng`, `status`, `pipelineStage`, `systemSize`, `concerns`, `technicianNotes`, `decisionReason` | `appointmentDate`, `appointmentTime`, `visitDate`, `visitMinutes`, `rep` |
| `leads` | `prospectId` | `stage`, `qual`, `consultation` | `activities`, `rep` |
| `appointments` | `customerName`, `address`, `date`, `time` | `durationMin`, `lat`, `lng`, `notes`, `done` | `rep` |
| `customers` | `name`, `phone` | | `code`, `rep` |
| `visits` | cannot be created | | `customerName`, `locationAddress`, `lat`, `lng`, `checkInTime`, `visitDate`, `notes`, `rep` |
| `knocks` | cannot be created | | `outcome`, `label`, `at`, `rep` |

Creating also requires `externalId`: the calling app's own id for the record. A field that is not listed is refused. Dates are `YYYY-MM-DD`, times `HH:MM`. A validation error lists the allowed values for `status`, `stage` and similar fields.

## Which records can be changed

Each record says where it came from:

- `"source": "integration"`, `"editable": true`: created through this API. It can be updated here.
- `"source": "app"`, `"editable": false`: entered in this app. It lives on a rep's device, which would overwrite an outside change, so an update answers `409 read_only_record`.

Records created through the API are stored on the server and returned by this API. They are not shown on this app's screens or in `/api/export`: the app has no verified sign-in, so showing them would expose them to anyone who opens the site.

## Duplicates

- Repeating a create with the same `externalId` and data returns the first record with `200` and `"created": false`, so retrying is safe.
- The same `externalId` with different data answers `409 external_id_in_use`.
- A record that matches another one answers `409 duplicate_record` with its id. Records match on: prospects, address; leads, prospect; appointments, address + date + time; customers, last 10 digits of the phone.
- An `externalId` starting with `volt360:` answers `409 circular_record`: it marks a record this app sent out.

## Examples

Create:

```http
POST /api/integration/prospects
Content-Type: application/json

{"externalId":"voltage-1042","customerName":"Dana Fox","locationAddress":"2210 Reading Rd, Cincinnati, OH 45202","phone":"513-555-0142","status":"Follow up"}
```

```json
201
{"ok":true,"created":true,"record":{"id":"int_a915ec97e0b57a8d336ad8e4","source":"integration","editable":true,"externalId":"voltage-1042","createdAt":"2026-12-28T17:22:25.117Z","updatedAt":"2026-12-28T17:22:25.117Z","customerName":"Dana Fox","locationAddress":"2210 Reading Rd, Cincinnati, OH 45202","phone":"513-555-0142","status":"Follow up"},"requestId":"req_bd4c7f3595ecb76fa2"}
```

Update:

```http
PATCH /api/integration/prospects/int_a915ec97e0b57a8d336ad8e4
Content-Type: application/json

{"status":"Appt set","systemSize":"8.2 kW"}
```

The answer is `200` with the whole record.

Read:

```http
GET /api/integration/prospects?limit=50&offset=0
```

```json
200
{"ok":true,"total":1,"limit":50,"offset":0,"records":[{"id":"int_a915ec97e0b57a8d336ad8e4","source":"integration","...":"..."}],"requestId":"req_5ca6a04ae8647bc2c8"}
```

Refused:

```json
409
{"ok":false,"code":"duplicate_record","message":"A matching record already exists.","details":{"existingId":"int_a915ec97e0b57a8d336ad8e4","source":"integration"},"requestId":"req_18562f7f50904e702a"}
```

```json
400
{"ok":false,"code":"validation_failed","message":"Some fields are not valid.","details":[{"field":"owner_hash","message":"This field is not allowed."}],"requestId":"req_ddcf32bde004995bc4"}
```

## Errors

| Status | `code` |
|---|---|
| 400 | `validation_failed`, `invalid_payload`, `invalid_json`, `invalid_query`, `invalid_path` |
| 401 | `unauthorized` |
| 403 | A cross-site browser write (no `code`) |
| 404 | `not_found`, `unknown_entity` |
| 405 | `method_not_allowed` |
| 409 | `duplicate_record`, `external_id_in_use`, `read_only_record`, `circular_record` |
| 413, 415 | `too_large` (over 32 KB), `wrong_type` (not JSON) |
| 429 | `rate_limited` (120 requests a minute per caller on Vercel; the Docker service has no limit) |
| 503 | `not_configured`, `unavailable` |

Retry only `429` and `503`, after a pause.

## Logs

The newest 1000 changes and failures are kept with their time, method, entity, record id, status, code and field names, never the values. Every answer's `requestId` matches its log entry. Successful reads and requests without a valid key are written to the hosting provider's function logs only.

## The calling side: a Voltage backend function

Save `SOLAR360_URL` (`https://volt360app-2.vercel.app`) and `SOLAR360_INTEGRATION_KEY` as secrets in Voltage. The page calls this function; the key never leaves the server.

```js
import { createClientFromRequest } from 'npm:@base44/sdk';

const ENTITIES = ['prospects', 'leads', 'appointments', 'customers', 'visits', 'knocks'];
const METHODS = { read: 'GET', create: 'POST', update: 'PATCH' };

Deno.serve(async (req) => {
    const user = await createClientFromRequest(req).auth.me().catch(() => null);
    if (user?.role !== 'admin') { return Response.json({ ok: false, message: 'Not allowed.' }, { status: 403 }); }

    const { action, entity, id, data, limit = 50, offset = 0 } = await req.json();
    if (!ENTITIES.includes(entity) || !Object.hasOwn(METHODS, action)) {
        return Response.json({ ok: false, message: 'Unknown request.' }, { status: 400 });
    }
    const url = new URL(`/api/integration/${entity}${id ? '/' + encodeURIComponent(id) : ''}`, Deno.env.get('SOLAR360_URL'));
    if (action === 'read' && !id) { url.search = new URLSearchParams({ limit, offset }).toString(); }

    const answer = await fetch(url, {
        method: METHODS[action],
        headers: { Authorization: `Bearer ${Deno.env.get('SOLAR360_INTEGRATION_KEY')}`, 'Content-Type': 'application/json' },
        body: action === 'read' ? undefined : JSON.stringify(data),
    });
    return Response.json(await answer.json(), { status: answer.status });
});
```

This example lets only Voltage admins through. Change the role check if other people should have access.
