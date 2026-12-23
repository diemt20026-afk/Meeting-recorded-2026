/**
 * Security Rules Specification Verification (Dirty Dozen Test Matrix)
 * Verifies that all 12 adversarial payloads fail against firestore.rules.
 */

export const DIRTY_DOZEN_PAYLOADS = [
  {
    name: '1. Unauthenticated Create',
    auth: null,
    path: '/users/u1/meetings/m1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '2. Unverified Email Write',
    auth: { uid: 'u1', token: { email_verified: false } },
    path: '/users/u1/meetings/m1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '3. Cross-User Spoof',
    auth: { uid: 'u2', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '4. OwnerId Spoofing',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'create',
    data: { ownerId: 'u2' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '5. Orphaned Meeting (No Parent User Doc)',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'create',
    parentExists: false,
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '6. Shadow Field Injection',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'create',
    data: { isAdmin: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '7. ID Poisoning',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/bad$id!',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '8. Client Timestamp Forgery',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'create',
    data: { createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '9. Immutable Field Tampering',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'update',
    data: { ownerId: 'u2' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '10. Terminal State Bypass',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'update',
    existingStatus: 'finalized',
    data: { summaryTh: 'Tampered' },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '11. Oversized Array Exhaustion',
    auth: { uid: 'u1', token: { email_verified: true } },
    path: '/users/u1/meetings/m1',
    operation: 'create',
    data: { actionItemsCount: 50 },
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '12. Blanket List Query Scraping',
    auth: { uid: 'u2', token: { email_verified: true } },
    path: '/users/u1/meetings',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
  },
];
