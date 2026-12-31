import { createClient, type Client } from '@libsql/client';
import { DEFAULT_CATEGORY, isExpenseCategory } from '../shared/categories.js';
import { creatorOf } from '../shared/money.js';
import type { Expense, ExpenseProposal, Group, Member, SplitMode } from '../shared/types.js';
import type { GroupPersistence } from './store.js';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS groups (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     currency TEXT NOT NULL,
     join_code TEXT NOT NULL UNIQUE,
     created_at TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS members (
     id TEXT PRIMARY KEY,
     group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     color TEXT NOT NULL,
     joined_at TEXT NOT NULL,
     active INTEGER NOT NULL DEFAULT 1
   )`,
  `CREATE TABLE IF NOT EXISTS expenses (
     id TEXT PRIMARY KEY,
     group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
     description TEXT NOT NULL,
     amount_cents INTEGER NOT NULL,
     payer_id TEXT NOT NULL,
     date TEXT NOT NULL,
     split_mode TEXT NOT NULL,
     shares_json TEXT NOT NULL,
     category TEXT NOT NULL DEFAULT 'altro',
     created_by TEXT,
     pending_json TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_members_group ON members(group_id)`,
  `CREATE INDEX IF NOT EXISTS idx_expenses_group ON expenses(group_id)`,
];

/**
 * Persists XSplit data on Turso (libSQL).
 *
 * Free-tier friendly strategy:
 * - reads happen only once at startup (`load`), never per request;
 * - writes touch only the mutated group (a few upserts + pruning of deleted
 *   expenses), executed as a single atomic batch;
 * - writes are serialized through a queue so bursts coalesce without errors.
 */
export class TursoPersistence implements GroupPersistence {
  private readonly client: Client;
  private queue: Promise<void> = Promise.resolve();
  private schemaReady = false;

  constructor(url: string, authToken?: string) {
    this.client = createClient({ url, authToken });
  }

  /** Returns a Turso persistence when TURSO_DATABASE_URL is configured, otherwise null. */
  static fromEnv(): TursoPersistence | null {
    const url = process.env.TURSO_DATABASE_URL;
    if (!url) return null;
    return new TursoPersistence(url, process.env.TURSO_AUTH_TOKEN);
  }

  private async ensureSchema(): Promise<void> {
    if (this.schemaReady) return;
    await this.client.batch(SCHEMA.map((sql) => ({ sql })), 'write');
    // Migrazione per database esistenti: aggiunge le colonne mancanti (ignorate se gia presenti).
    for (const column of ['created_by TEXT', 'pending_json TEXT']) {
      try {
        await this.client.execute(`ALTER TABLE expenses ADD COLUMN ${column}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!message.includes('duplicate column')) throw err;
      }
    }
    this.schemaReady = true;
  }

  async load(): Promise<Group[]> {
    await this.ensureSchema();
    const [groupsRes, membersRes, expensesRes] = await Promise.all([
      this.client.execute('SELECT id, name, currency, join_code, created_at FROM groups ORDER BY created_at ASC'),
      this.client.execute('SELECT id, group_id, name, color, joined_at, active FROM members ORDER BY group_id, joined_at, rowid'),
      this.client.execute(
        'SELECT id, group_id, description, amount_cents, payer_id, date, split_mode, shares_json, category, created_by, pending_json, created_at, updated_at FROM expenses ORDER BY group_id, created_at, rowid',
      ),
    ]);

    const membersByGroup = new Map<string, Member[]>();
    for (const row of membersRes.rows) {
      const member: Member = {
        id: String(row.id),
        name: String(row.name),
        color: String(row.color),
        joinedAt: String(row.joined_at),
        active: Number(row.active) === 1,
      };
      const list = membersByGroup.get(String(row.group_id)) ?? [];
      list.push(member);
      membersByGroup.set(String(row.group_id), list);
    }

    const expensesByGroup = new Map<string, Expense[]>();
    for (const row of expensesRes.rows) {
      let shares: Record<string, number> = {};
      try {
        const parsed: unknown = JSON.parse(String(row.shares_json ?? '{}'));
        if (parsed && typeof parsed === 'object') shares = parsed as Record<string, number>;
      } catch {
        shares = {};
      }
      const category = String(row.category ?? '');
      let pendingEdit: ExpenseProposal | null = null;
      try {
        const rawPending = row.pending_json ? JSON.parse(String(row.pending_json)) : null;
        if (rawPending && typeof rawPending === 'object' && typeof rawPending.proposedBy === 'string') {
          pendingEdit = rawPending as ExpenseProposal;
        }
      } catch {
        pendingEdit = null;
      }
      const expense: Expense = {
        id: String(row.id),
        description: String(row.description),
        amountCents: Number(row.amount_cents),
        payerId: String(row.payer_id),
        date: String(row.date),
        category: isExpenseCategory(category) ? category : DEFAULT_CATEGORY,
        createdBy: row.created_by ? String(row.created_by) : String(row.payer_id),
        pendingEdit,
        splitMode: String(row.split_mode) as SplitMode,
        shares,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
      const list = expensesByGroup.get(String(row.group_id)) ?? [];
      list.push(expense);
      expensesByGroup.set(String(row.group_id), list);
    }

    return groupsRes.rows.map((row) => {
      const id = String(row.id);
      return {
        id,
        name: String(row.name),
        currency: String(row.currency),
        joinCode: String(row.join_code),
        createdAt: String(row.created_at),
        members: membersByGroup.get(id) ?? [],
        expenses: expensesByGroup.get(id) ?? [],
      } satisfies Group;
    });
  }

  saveGroup(group: Group): Promise<void> {
    // Serialize writes; each call snapshots the group so later mutations don't leak in.
    const snapshot = structuredClone(group);
    const run = this.queue.then(() => this.writeGroup(snapshot));
    this.queue = run.catch((err) => {
      console.error('[xsplit] Errore scrittura Turso:', err);
    });
    return run;
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  private async writeGroup(group: Group): Promise<void> {
    await this.ensureSchema();
    const statements: { sql: string; args: (string | number | null)[] }[] = [];

    statements.push({
      sql: `INSERT INTO groups (id, name, currency, join_code, created_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, currency = excluded.currency, join_code = excluded.join_code`,
      args: [group.id, group.name, group.currency, group.joinCode, group.createdAt],
    });

    for (const m of group.members) {
      statements.push({
        sql: `INSERT INTO members (id, group_id, name, color, joined_at, active) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET name = excluded.name, color = excluded.color, joined_at = excluded.joined_at, active = excluded.active`,
        args: [m.id, group.id, m.name, m.color, m.joinedAt, m.active ? 1 : 0],
      });
    }
    if (group.members.length > 0) {
      statements.push({
        sql: `DELETE FROM members WHERE group_id = ? AND id NOT IN (${group.members.map(() => '?').join(', ')})`,
        args: [group.id, ...group.members.map((m) => m.id)],
      });
    } else {
      statements.push({ sql: 'DELETE FROM members WHERE group_id = ?', args: [group.id] });
    }

    for (const e of group.expenses) {
      statements.push({
        sql: `INSERT INTO expenses (id, group_id, description, amount_cents, payer_id, date, split_mode, shares_json, category, created_by, pending_json, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET description = excluded.description, amount_cents = excluded.amount_cents,
                payer_id = excluded.payer_id, date = excluded.date, split_mode = excluded.split_mode,
                shares_json = excluded.shares_json, category = excluded.category, created_by = excluded.created_by,
                pending_json = excluded.pending_json, updated_at = excluded.updated_at`,
        args: [
          e.id,
          group.id,
          e.description,
          e.amountCents,
          e.payerId,
          e.date,
          e.splitMode,
          JSON.stringify(e.shares),
          isExpenseCategory(e.category) ? e.category : DEFAULT_CATEGORY,
          creatorOf(e),
          e.pendingEdit ? JSON.stringify(e.pendingEdit) : null,
          e.createdAt,
          e.updatedAt,
        ],
      });
    }
    if (group.expenses.length > 0) {
      statements.push({
        sql: `DELETE FROM expenses WHERE group_id = ? AND id NOT IN (${group.expenses.map(() => '?').join(', ')})`,
        args: [group.id, ...group.expenses.map((e) => e.id)],
      });
    } else {
      statements.push({ sql: 'DELETE FROM expenses WHERE group_id = ?', args: [group.id] });
    }

    await this.client.batch(statements, 'write');
  }
}
