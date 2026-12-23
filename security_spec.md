# Security Specification: ScribeNote AI Meeting Minutes

## 1. Data Invariants
1. **Owner-Only Isolation**: Every `Meeting` document under `/users/{userId}/meetings/{meetingId}` belongs strictly to `{userId}` (`ownerId == request.auth.uid && userId == request.auth.uid`), and the parent `/users/{userId}` document must exist (Master Gate).
2. **Verified Identity**: Only authenticated users with verified emails (`request.auth.token.email_verified == true`) may read or write user/meeting documents.
3. **Immutable Audit Fields**: `id`, `ownerId`, `uid`, and `createdAt` cannot be modified after document creation; `createdAt` and `updatedAt` must strictly equal `request.time`.
4. **Strict Payload Boundaries**: Every string and array field is bounded in size, all IDs match `^[a-zA-Z0-9_\\-]+$`, and no shadow/unknown fields are permitted (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update).
5. **Terminal State Locking**: Once a meeting's `status` reaches `'finalized'`, further content updates are rejected.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Create**: Creating `/users/u1/meetings/m1` when `request.auth == null`.
2. **Unverified Email Write**: Creating `/users/u1/meetings/m1` when `request.auth.token.email_verified == false`.
3. **Cross-User Spoof**: User `u2` attempting to read or create under `/users/u1/meetings/m1`.
4. **OwnerId Spoofing**: User `u1` creating `/users/u1/meetings/m1` with `ownerId: "u2"`.
5. **Orphaned Meeting**: User `u1` creating `/users/u1/meetings/m1` before `/users/u1` exists.
6. **Shadow Field Injection**: Creating a meeting with an extra `"isAdmin": true` or `"role": "owner"` key.
7. **ID Poisoning**: Creating `/users/u1/meetings/invalid$id!` or a 200-char ID.
8. **Client Timestamp Forgery**: Creating a meeting with a forged past `createdAt` instead of `request.time`.
9. **Immutable Field Tampering**: Updating `ownerId` or `createdAt` on an existing meeting.
10. **Terminal State Bypass**: Updating `summaryTh` on a meeting whose existing `status` is `'finalized'`.
11. **Oversized Array / String Exhaustion**: Creating a meeting with 50 actionItems (limit 40) or a 250KB transcript.
12. **Blanket List Query Scraping**: User `u2` executing a list query on `/users/u1/meetings`.
