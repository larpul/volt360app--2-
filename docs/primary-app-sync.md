# Sync with the primary app

This app's server exchanges approved records with the primary Base44 app. No page and no browser takes part, and neither secret leaves the server.

- `server/primary-sync.js`: the sync and the connection test
- `server/primary-mapping.js`: approved entities, directions and field names
- `server/primary-client.js`: the only code that calls the primary app (timeouts, retries)

## Set up

1. In the primary app, add the function below and a secret `SOLAR360_SYNC_KEY` with the same value as `PRIMARY_APP_INTEGRATION_KEY` here.
2. Here and in Vercel, set `PRIMARY_APP_URL` (https; an address without a path gets `/functions/solar360Integration`) and `PRIMARY_APP_INTEGRATION_KEY` (at least 16 characters, 32 or more advised).
3. Run the read-only test, then the full test.
4. Set `PRIMARY_SYNC_ENABLED` to `true` and redeploy. Until then no sync runs.
5. Run a sync, and repeat it as often as records should move. Nothing here runs it on a timer.

## Endpoints

All need `Authorization: Bearer <INTEGRATION_API_KEY>`.

| Request | Does |
|---|---|
| `GET /api/integration/sync` | Whether it is configured, tested and enabled, and the last run |
| `POST /api/integration/sync/test` with `{}` | Read-only test. Changes nothing in the primary app |
| `POST /api/integration/sync/test` with `{"write":true}` | Full test. Creates one customer, "Integration Test (safe to delete)", sends it twice, changes it and reads it back |
| `POST /api/integration/sync` | One sync |
| `GET /api/integration/logs` | Activity: direction, entity, record id, result, field names; never values |

A sync needs a passed full test for the current address, key and mapping. Changing one of them, or a failed test, closes it again. Preview and production are tested separately.

```bash
curl -X POST https://volt360app-2.vercel.app/api/integration/sync/test \
  -H "Authorization: Bearer $INTEGRATION_API_KEY" -H "Content-Type: application/json" -d '{"write":true}'
```

```json
{"ok":true,"write":true,"checks":[{"name":"A wrong key is refused","passed":true}],"syncAllowed":true}
```

## Permissions

This app has no verified sign-in, so its users cannot be told apart and none of them can start a sync. Only a server holding `INTEGRATION_API_KEY` can. To offer a button in the primary app, call these endpoints from a function there that first checks the user's role.

## Rules

- **Owner.** Records entered here are sent and later changes follow. Records that belong to the primary app are stored here and later changes follow. Neither is sent back to its owner, so nothing circles.
- **External ids.** A sent record carries `externalId` `volt360:<id here>`. A received one keeps the primary app's id as its `externalId`.
- **Duplicates.** A record both apps already have (same address, phone, prospect or appointment slot) is linked. Neither copy is changed.
- **Not on this app's screens.** Received records are readable through `/api/integration`, not on the pages, because anyone can open the site.
- **Deletes** are not synced. Built-in samples are never sent.
- **Failures.** Timeouts, `429` and `5xx` are tried three times. One bad record is logged and skipped; a refused key or three failed records in a row through an outage stop the run. A run stops after about 45 seconds with `"complete": false`, and the next one continues.

## The primary app's function

Name it `solar360Integration`. Set `ENTITIES` to that app's entity names and add an `externalId` text field to each of them. If its field names differ from `server/primary-mapping.js`, change the right-hand names there and `FIELDS` and `SAME` here.

```js
import { createClientFromRequest } from 'npm:@base44/sdk';

const ENTITIES = { prospects: 'Prospect', leads: 'Lead', appointments: 'Appointment', customers: 'Customer' };
const FIELDS = {
    prospects: ['customerName', 'locationAddress', 'ownerName', 'phone', 'email', 'lat', 'lng', 'status', 'pipelineStage', 'systemSize', 'concerns', 'technicianNotes', 'decisionReason'],
    leads: ['prospectId', 'stage', 'qual', 'consultation'],
    appointments: ['customerName', 'address', 'date', 'time', 'durationMin', 'lat', 'lng', 'notes', 'done'],
    customers: ['name', 'phone'],
};
// Two records with the same values here are the same record.
const SAME = { prospects: ['locationAddress'], leads: ['prospectId'], appointments: ['address', 'date', 'time'], customers: ['phone'] };

const pick = (entity, item) => Object.fromEntries([...FIELDS[entity], 'externalId'].filter((field) => item[field] !== undefined).map((field) => [field, item[field]]));
const refuse = (status, code, details) => Response.json({ ok: false, code, details }, { status });
const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));

async function allowed(req) {
    const key = Deno.env.get('SOLAR360_SYNC_KEY') || '';
    if (key.length < 16) { return false; }
    const [sent, expected] = await Promise.all([digest(req.headers.get('X-Integration-Key') || ''), digest(key)]);
    return sent.reduce((difference, byte, i) => difference | (byte ^ expected[i]), 0) === 0;
}

Deno.serve(async (req) => {
    if (!await allowed(req)) { return refuse(401, 'unauthorized'); }
    const { action, entity, id, data, limit = 50, offset = 0 } = await req.json().catch(() => ({}));
    if (!Object.hasOwn(ENTITIES, entity || '')) { return refuse(404, 'unknown_entity'); }
    const table = createClientFromRequest(req).asServiceRole.entities[ENTITIES[entity]];
    const present = (item) => ({ id: item.id, ...pick(entity, item) });
    const byId = async () => (await table.filter({ id: String(id) }))[0];

    try {
        if (action === 'read' && !id) {
            const records = await table.list('created_date', Math.min(Number(limit) || 50, 200), Number(offset) || 0);
            return Response.json({ ok: true, records: records.map(present) });
        }
        if (action === 'create') {
            if (!data?.externalId) { return refuse(400, 'validation_failed'); }
            const [known] = await table.filter({ externalId: String(data.externalId) });
            if (known) { return Response.json({ ok: true, created: false, record: present(known) }); }
            const [match] = await table.filter(Object.fromEntries(SAME[entity].map((field) => [field, data[field]])));
            if (match) { return refuse(409, 'duplicate_record', { existingId: match.id }); }
            return Response.json({ ok: true, created: true, record: present(await table.create(pick(entity, data))) }, { status: 201 });
        }
        const current = id && await byId();
        if (!current) { return refuse(404, 'not_found'); }
        if (action === 'read') { return Response.json({ ok: true, record: present(current) }); }
        if (action !== 'update') { return refuse(400, 'unknown_action'); }
        // Only records this app sent may be changed from here.
        if (!String(current.externalId || '').startsWith('volt360:')) { return refuse(409, 'read_only_record'); }
        const { externalId, ...changes } = pick(entity, data || {});
        await table.update(id, changes);
        return Response.json({ ok: true, record: present(await byId()) });
    } catch (error) {
        console.error('solar360Integration failed', error.name);
        return refuse(503, 'unavailable');
    }
});
```
