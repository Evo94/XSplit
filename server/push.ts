import { createClient } from '@libsql/client';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as webpushModule from 'web-push';

// web-push is CommonJS: normalize default vs namespace export across runtimes (Node ESM / Vitest).
const wp = ((webpushModule as unknown as { default?: typeof webpushModule }).default ??
  webpushModule) as typeof webpushModule;

export interface PushSubscriptionRecord {
  endpoint: string;
  groupId: string;
  memberId: string | null;
  keys: { p256dh: string; auth: string };
}

export interface PushStore {
  init(): Promise<void>;
  save(record: PushSubscriptionRecord): Promise<void>;
  remove(endpoint: string, groupId?: string): Promise<void>;
  listByGroup(groupId: string): Promise<PushSubscriptionRecord[]>;
}

/** Stores push subscriptions in a JSON file (local development / no Turso). */
export class JsonPushStore implements PushStore {
  private records: PushSubscriptionRecord[] = [];

  constructor(private readonly file: string) {}

  async init(): Promise<void> {
    if (!existsSync(this.file)) {
      this.records = [];
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as PushSubscriptionRecord[];
      this.records = Array.isArray(parsed) ? parsed : [];
    } catch {
      this.records = [];
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.records, null, 2), 'utf8');
    renameSync(tmp, this.file);
  }

  async save(record: PushSubscriptionRecord): Promise<void> {
    const idx = this.records.findIndex((r) => r.endpoint === record.endpoint && r.groupId === record.groupId);
    if (idx >= 0) this.records[idx] = record;
    else this.records.push(record);
    this.persist();
  }

  async remove(endpoint: string, groupId?: string): Promise<void> {
    this.records = this.records.filter(
      (r) => !(r.endpoint === endpoint && (groupId === undefined || r.groupId === groupId)),
    );
    this.persist();
  }

  async listByGroup(groupId: string): Promise<PushSubscriptionRecord[]> {
    return this.records.filter((r) => r.groupId === groupId);
  }
}

/** Stores push subscriptions in Turso (same database as groups/members/expenses). */
export class LibsqlPushStore implements PushStore {
  private readonly client;

  constructor(url: string, authToken?: string) {
    this.client = createClient({ url, authToken });
  }

  async init(): Promise<void> {
    await this.client.execute(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT NOT NULL,
      group_id TEXT NOT NULL,
      member_id TEXT,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      PRIMARY KEY (endpoint, group_id)
    )`);
  }

  async save(record: PushSubscriptionRecord): Promise<void> {
    await this.ensureTable();
    await this.client.execute({
      sql: `INSERT INTO push_subscriptions (endpoint, group_id, member_id, p256dh, auth) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(endpoint, group_id) DO UPDATE SET member_id = excluded.member_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      args: [record.endpoint, record.groupId, record.memberId, record.keys.p256dh, record.keys.auth],
    });
  }

  async remove(endpoint: string, groupId?: string): Promise<void> {
    await this.ensureTable();
    if (groupId) {
      await this.client.execute({
        sql: 'DELETE FROM push_subscriptions WHERE endpoint = ? AND group_id = ?',
        args: [endpoint, groupId],
      });
    } else {
      await this.client.execute({ sql: 'DELETE FROM push_subscriptions WHERE endpoint = ?', args: [endpoint] });
    }
  }

  async listByGroup(groupId: string): Promise<PushSubscriptionRecord[]> {
    await this.ensureTable();
    const res = await this.client.execute({
      sql: 'SELECT endpoint, group_id, member_id, p256dh, auth FROM push_subscriptions WHERE group_id = ?',
      args: [groupId],
    });
    return res.rows.map((row) => ({
      endpoint: String(row.endpoint),
      groupId: String(row.group_id),
      memberId: row.member_id ? String(row.member_id) : null,
      keys: { p256dh: String(row.p256dh), auth: String(row.auth) },
    }));
  }

  private tableReady = false;
  private async ensureTable(): Promise<void> {
    if (!this.tableReady) {
      await this.init();
      this.tableReady = true;
    }
  }
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export class PushService {
  private readonly vapid?: VapidConfig;

  constructor(
    private readonly store: PushStore,
    vapid?: VapidConfig,
  ) {
    this.vapid = vapid;
    if (vapid) {
      wp.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
    }
  }

  get enabled(): boolean {
    return Boolean(this.vapid);
  }

  publicKey(): string | null {
    return this.vapid?.publicKey ?? null;
  }

  async init(): Promise<void> {
    await this.store.init();
  }

  async subscribe(record: PushSubscriptionRecord): Promise<void> {
    await this.store.save(record);
  }

  async unsubscribe(endpoint: string, groupId?: string): Promise<void> {
    await this.store.remove(endpoint, groupId);
  }

  /**
   * Sends a notification to every device subscribed to the group,
   * except the member who caused the event (excludeMemberId).
   * Dead subscriptions (404/410) are pruned automatically.
   */
  async notify(
    groupId: string,
    excludeMemberId: string | null,
    title: string,
    body: string,
    url: string,
  ): Promise<void> {
    if (!this.vapid) return;
    let subs: PushSubscriptionRecord[];
    try {
      subs = await this.store.listByGroup(groupId);
    } catch (err) {
      console.error('[xsplit] Errore lettura sottoscrizioni push:', err);
      return;
    }
    const targets = subs.filter((s) => s.memberId === null || s.memberId !== excludeMemberId);
    await this.sendTo(targets, groupId, title, body, url);
  }

  /** Sends a notification only to devices subscribed as the given member (e.g. the expense creator). */
  async notifyMember(
    groupId: string,
    memberId: string,
    title: string,
    body: string,
    url: string,
  ): Promise<void> {
    if (!this.vapid) return;
    let subs: PushSubscriptionRecord[];
    try {
      subs = await this.store.listByGroup(groupId);
    } catch (err) {
      console.error('[xsplit] Errore lettura sottoscrizioni push:', err);
      return;
    }
    const targets = subs.filter((s) => s.memberId === memberId);
    await this.sendTo(targets, groupId, title, body, url);
  }

  private async sendTo(
    targets: PushSubscriptionRecord[],
    groupId: string,
    title: string,
    body: string,
    url: string,
  ): Promise<void> {
    if (!targets.length) return;
    const payload = JSON.stringify({ title, body, url, tag: `xsplit-${groupId}` });
    await Promise.allSettled(
      targets.map(async (sub) => {
        try {
          await wp.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } },
            payload,
            { timeout: 10000 },
          );
        } catch (err) {
          const status = (err as { statusCode?: number })?.statusCode;
          if (status === 404 || status === 410) {
            await this.store.remove(sub.endpoint, sub.groupId).catch(() => undefined);
          } else {
            console.error('[xsplit] Errore invio push:', err);
          }
        }
      }),
    );
  }
}

/**
 * Builds the push service from environment variables:
 * - storage: Turso when TURSO_DATABASE_URL is set, JSON file otherwise;
 * - VAPID keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (generate with `npm run push:keys`).
 */
export function createPushServiceFromEnv(): PushService {
  const tursoUrl = process.env.TURSO_DATABASE_URL;
  const store: PushStore = tursoUrl
    ? new LibsqlPushStore(tursoUrl, process.env.TURSO_AUTH_TOKEN)
    : new JsonPushStore(
        join(process.env.XSPLIT_DATA_DIR ?? join(process.cwd(), 'data'), 'push-subscriptions.json'),
      );
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const vapid: VapidConfig | undefined =
    publicKey && privateKey
      ? { publicKey, privateKey, subject: process.env.VAPID_SUBJECT || 'mailto:xsplit@example.com' }
      : undefined;
  return new PushService(store, vapid);
}
