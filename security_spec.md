# Security Specification & Payload-First Verification

## 1. Data Invariants
1. **Immutable Super Admin**: `mustafanaseer5@gmail.com` is always `super_admin` with full permissions and can never be deleted, disabled, or downgraded by any admin record update.
2. **Email Verification Gate**: All authenticated admin checks require `request.auth.token.email_verified == true` so spoofed unverified email tokens are rejected.
3. **Strict Credential Isolation**: Upstream `servers` credentials (`username`, `password`) and `admins` records are strictly confined to authorized admins with matching permissions; end-user playback reads are separated to active `channels` and healthy `channel_streams` only.
4. **Relational Integrity**: Every `channel_streams` write verifies parent `channels/{channelId}` and `servers/{serverId}` exist; every `failover_events` creation verifies `channels/{channelId}`, `channel_streams/{streamId}`, and `servers/{serverId}` exist; `devices` linked to a `subscriptionId` verify `subscriptions/{subscriptionId}` exists.
5. **Temporal Integrity & Field Whitelisting**: Every document create/update validates exact required/allowed keys (`hasAll` + `hasOnly`), string length bounds, ID regex (`^[a-zA-Z0-9_\-]+$`), immutable `createdAt`, and server timestamps (`request.time`).

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. Unauthenticated read of `/servers/srv_1` -> DENIED.
2. Unverified email (`email_verified: false`) pretending to be `mustafanaseer5@gmail.com` reading `/admins/mustafanaseer5@gmail.com` -> DENIED.
3. Non-admin authenticated user listing `/admins` or `/servers` -> DENIED.
4. Active editor without `permissions.admins` creating a new doc in `/admins/attacker@evil.com` -> DENIED.
5. Active admin attempting to delete or set `isActive: false` on `/admins/mustafanaseer5@gmail.com` -> DENIED.
6. Active admin sending a shadow field (`"isGodMode": true`) in `/servers/srv_1` -> DENIED (`hasOnly` rejection).
7. Active admin creating `/channels/bad id with spaces!` -> DENIED (`isValidId` regex rejection).
8. Active admin injecting a 2KB string into `channel.name` -> DENIED (`.size() <= 160` rejection).
9. Active admin forging `createdAt` to a past client timestamp on `/devices/dev_1` -> DENIED (`request.time` check).
10. Active admin trying to modify immutable `createdAt` on `/devices/dev_1` update -> DENIED.
11. Active admin creating `/channel_streams/st_1` referencing nonexistent `serverId` -> DENIED (`exists()` relational check).
12. Active admin creating `/devices/dev_1` with `status: "hacked"` -> DENIED (enum check).
