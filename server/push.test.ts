import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import * as webpushModule from 'web-push';

const webpush = ((webpushModule as unknown as { default?: typeof webpushModule }).default ??
  webpushModule) as typeof webpushModule;
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index.js';
import { JsonPushStore, PushService, type PushSubscriptionRecord } from './push.js';
import { Store } from './store.js';

let dir: string;
let store: Store;
let pushStore: JsonPushStore;
let push: PushService;
let app: ReturnType<typeof createApp>;
let publicKey: string;

const rec = (overrides: Partial<PushSubscriptionRecord> = {}): PushSubscriptionRecord => ({
  endpoint: 'https://push.example.com/abc',
  groupId: 'g1',
  memberId: 'm1',
  keys: { p256dh: 'pk', auth: 'ak' },
  ...overrides,
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'xsplit-push-test-'));
  pushStore = new JsonPushStore(join(dir, 'subs.json'));
  await pushStore.init();
  const vapid = webpush.generateVAPIDKeys();
  publicKey = vapid.publicKey;
  push = new PushService(pushStore, {
    publicKey: vapid.publicKey,
    privateKey: vapid.privateKey,
    subject: 'mailto:test@example.com',
  });
  store = new Store(join(dir, 'db.json'));
  app = createApp(store, push);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('JsonPushStore', () => {
  it('saves, lists by group and upserts by endpoint+group', async () => {
    await pushStore.save(rec());
    await pushStore.save(rec({ endpoint: 'https://push.example.com/def', memberId: 'm2' }));
    await pushStore.save(rec({ groupId: 'g2' }));
    expect(await pushStore.listByGroup('g1')).toHaveLength(2);
    expect(await pushStore.listByGroup('g2')).toHaveLength(1);

    // Re-subscribe same endpoint+group with a different member -> update, not duplicate.
    await pushStore.save(rec({ memberId: 'm9' }));
    const list = await pushStore.listByGroup('g1');
    expect(list).toHaveLength(2);
    expect(list.find((r) => r.endpoint.endsWith('abc'))?.memberId).toBe('m9');
  });

  it('removes by endpoint and group', async () => {
    await pushStore.remove('https://push.example.com/abc', 'g1');
    expect(await pushStore.listByGroup('g1')).toHaveLength(1);
    await pushStore.remove('https://push.example.com/def');
    expect(await pushStore.listByGroup('g1')).toHaveLength(0);
  });
});

describe('Push API + service', () => {
  it('exposes the VAPID public key', async () => {
    const res = await request(app).get('/api/push/pubkey');
    expect(res.status).toBe(200);
    expect(res.body.publicKey).toBe(publicKey);
  });

  it('subscribes and unsubscribes a device for a real group', async () => {
    const created = await request(app)
      .post('/api/groups')
      .send({ name: 'PushTest', creatorName: 'Anna' });
    expect(created.status).toBe(201);
    const groupId = created.body.group.id as string;
    const memberId = created.body.member.id as string;

    const sub = await request(app)
      .post('/api/push/subscribe')
      .send({
        groupId,
        memberId,
        subscription: { endpoint: 'https://push.example.com/xyz', keys: { p256dh: 'p', auth: 'a' } },
      });
    expect(sub.status).toBe(201);
    const stored = await pushStore.listByGroup(groupId);
    expect(stored).toHaveLength(1);
    expect(stored[0].memberId).toBe(memberId);

    const unsub = await request(app)
      .post('/api/push/unsubscribe')
      .send({ endpoint: 'https://push.example.com/xyz', groupId });
    expect(unsub.status).toBe(200);
    expect(await pushStore.listByGroup(groupId)).toHaveLength(0);
  });

  it('rejects invalid subscriptions and unknown groups', async () => {
    const bad = await request(app).post('/api/push/subscribe').send({ groupId: 'g1' });
    expect(bad.status).toBe(400);
    const ghost = await request(app)
      .post('/api/push/subscribe')
      .send({
        groupId: 'inesistente',
        subscription: { endpoint: 'https://e.example/x', keys: { p256dh: 'p', auth: 'a' } },
      });
    expect(ghost.status).toBe(404);
  });

  it('notify() is a no-op without subscriptions and does not throw', async () => {
    await expect(push.notify('nessun-gruppo', 'm1', 'Titolo', 'Body', '/groups/x')).resolves.toBeUndefined();
  });

  it('disabled service (no VAPID) reports no public key', async () => {
    const disabled = new PushService(new JsonPushStore(join(dir, 'other.json')));
    expect(disabled.enabled).toBe(false);
    expect(disabled.publicKey()).toBeNull();
  });
});
