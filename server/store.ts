import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_CATEGORY, isExpenseCategory } from '../shared/categories.js';
import { applyProposal, colorForName, creatorOf, includeMembersInExpense, makeId, makeJoinCode, proposalFromExpense, todayISO, validateExpense } from '../shared/money.js';
import type {
  AddMemberInput,
  BulkIncludeInput,
  CreateExpenseInput,
  CreateGroupInput,
  Expense,
  Group,
  GroupSummary,
  Member,
  UpdateExpenseResult,
} from '../shared/types.js';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

interface Database {
  groups: Group[];
}

/** Pluggable persistence. The JSON-file backend is used locally/tests; Turso (libSQL) in production. */
export interface GroupPersistence {
  /** Load every group from the backing database (called once at startup). */
  load(): Promise<Group[]>;
  /** Persist a single group (and its members/expenses). Called on every mutation of that group. */
  saveGroup(group: Group): Promise<void>;
  /** Wait until all queued writes have been flushed. */
  flush(): Promise<void>;
}

export interface StoreOptions {
  file?: string;
  persistence?: GroupPersistence;
}

export class Store extends EventEmitter {
  private db: Database;
  private readonly file: string;
  private readonly persistence?: GroupPersistence;

  constructor(fileOrOptions?: string | StoreOptions) {
    super();
    const options: StoreOptions =
      typeof fileOrOptions === 'string' ? { file: fileOrOptions } : (fileOrOptions ?? {});
    this.persistence = options.persistence;
    this.file = options.file ?? join(process.env.XSPLIT_DATA_DIR ?? join(process.cwd(), 'data'), 'xsplit.json');
    // With an async persistence backend the data arrives via init(); JSON file loads synchronously.
    this.db = this.persistence ? { groups: [] } : this.load();
  }

  /** Loads data from the async persistence backend (Turso). No-op for the JSON file backend. */
  async init(): Promise<void> {
    if (!this.persistence) return;
    this.db.groups = await this.persistence.load();
  }

  /** Waits until pending writes to the database have been flushed. */
  async flush(): Promise<void> {
    if (this.persistence) await this.persistence.flush();
  }

  private load(): Database {
    if (!existsSync(this.file)) return { groups: [] };
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Database;
      const groups: Group[] = Array.isArray(parsed.groups) ? parsed.groups : [];
      for (const g of groups) for (const e of g.expenses) e.createdBy = e.createdBy || e.payerId;
      return { groups };
    } catch {
      return { groups: [] };
    }
  }

  private persist(group?: Group): void {
    if (this.persistence) {
      // Online DB: only the mutated group is written (a handful of row upserts, free-tier friendly).
      if (group) {
        void this.persistence.saveGroup(structuredClone(group)).catch((err) => {
          console.error('[xsplit] Errore salvataggio su database:', err);
        });
      }
      return;
    }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.db, null, 2), 'utf8');
    renameSync(tmp, this.file);
  }

  private emitGroup(group: Group): void {
    this.emit(`group:${group.id}`, group);
    this.emit('groups');
  }

  private findGroup(groupId: string): Group {
    const group = this.db.groups.find((g) => g.id === groupId);
    if (!group) throw new HttpError(404, 'Gruppo non trovato.');
    return group;
  }

  listGroups(myMemberId?: string): GroupSummary[] {
    return this.db.groups
      .map((g) => {
        const totalCents = g.expenses.reduce((s, e) => s + e.amountCents, 0);
        const summary: GroupSummary = {
          id: g.id,
          name: g.name,
          currency: g.currency,
          joinCode: g.joinCode,
          createdAt: g.createdAt,
          memberCount: g.members.filter((m) => m.active).length,
          expenseCount: g.expenses.length,
          totalCents,
        };
        if (myMemberId) {
          // Computed on the client where full group data is available; kept optional here.
          summary.myBalanceCents = 0;
        }
        return summary;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getGroupById(groupId: string): Group {
    return structuredClone(this.findGroup(groupId));
  }

  getGroupByCode(code: string): Group {
    const normalized = code.trim().toUpperCase();
    const group = this.db.groups.find((g) => g.joinCode.toUpperCase() === normalized);
    if (!group) throw new HttpError(404, 'Codice gruppo non valido.');
    return structuredClone(group);
  }

  createGroup(input: CreateGroupInput, currency?: string): { group: Group; member: Member } {
    const name = input.name?.trim();
    const creatorName = input.creatorName?.trim();
    if (!name) throw new HttpError(400, 'Inserisci un nome per il gruppo.');
    if (!creatorName) throw new HttpError(400, 'Inserisci il tuo nome.');

    const now = new Date().toISOString();
    const member: Member = {
      id: makeId('m'),
      name: creatorName,
      color: colorForName(creatorName),
      joinedAt: now,
      active: true,
    };
    let joinCode = makeJoinCode();
    while (this.db.groups.some((g) => g.joinCode === joinCode)) joinCode = makeJoinCode();

    const group: Group = {
      id: makeId('g'),
      name,
      currency: currency || input.currency || 'EUR',
      joinCode,
      createdAt: now,
      members: [member],
      expenses: [],
    };
    this.db.groups.push(group);
    this.persist(group);
    this.emitGroup(group);
    return { group: structuredClone(group), member: structuredClone(member) };
  }

  addMember(groupId: string, input: AddMemberInput): { group: Group; member: Member } {
    const group = this.findGroup(groupId);
    const name = input.name?.trim();
    if (!name) throw new HttpError(400, 'Inserisci il tuo nome per entrare nel gruppo.');

    // Rejoin if a previously removed member uses the same name
    const existing = group.members.find((m) => m.name.toLowerCase() === name.toLowerCase() && !m.active);
    if (existing) {
      existing.active = true;
      existing.joinedAt = new Date().toISOString();
      existing.name = name;
      this.persist(group);
      this.emitGroup(group);
      return { group: structuredClone(group), member: structuredClone(existing) };
    }

    const member: Member = {
      id: makeId('m'),
      name,
      color: colorForName(name, group.members),
      joinedAt: new Date().toISOString(),
      active: true,
    };
    group.members.push(member);
    this.persist(group);
    this.emitGroup(group);
    return { group: structuredClone(group), member: structuredClone(member) };
  }

  updateMember(groupId: string, memberId: string, patch: { name?: string; active?: boolean }): Group {
    const group = this.findGroup(groupId);
    const member = group.members.find((m) => m.id === memberId);
    if (!member) throw new HttpError(404, 'Membro non trovato.');
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name) throw new HttpError(400, 'Il nome non può essere vuoto.');
      member.name = name;
    }
    if (patch.active !== undefined) {
      if (patch.active === false && group.members.filter((m) => m.active).length <= 1) {
        throw new HttpError(400, 'Il gruppo deve avere almeno un membro attivo.');
      }
      member.active = patch.active;
    }
    this.persist(group);
    this.emitGroup(group);
    return structuredClone(group);
  }

  private buildExpense(group: Group, input: CreateExpenseInput, id?: string): Expense {
    const now = new Date().toISOString();
    const expense: Expense = {
      id: id ?? makeId('e'),
      description: input.description?.trim() || 'Spesa',
      amountCents: Number(input.amountCents),
      payerId: input.payerId,
      date: input.date || todayISO(),
      category: isExpenseCategory(input.category) ? input.category : (input.category ?? DEFAULT_CATEGORY),
      splitMode: input.splitMode,
      shares: input.shares,
      createdBy: group.members.some((m) => m.id === input.actorMemberId) ? (input.actorMemberId as string) : input.payerId,
      createdAt: now,
      updatedAt: now,
    };
    const error = validateExpense(expense, group);
    if (error) throw new HttpError(400, error);
    return expense;
  }

  createExpense(groupId: string, input: CreateExpenseInput): { group: Group; expense: Expense } {
    const group = this.findGroup(groupId);
    const expense = this.buildExpense(group, input);
    group.expenses.push(expense);
    this.persist(group);
    this.emitGroup(group);
    return { group: structuredClone(group), expense: structuredClone(expense) };
  }

  /**
   * Anyone may edit an expense, but the change is applied immediately only when
   * the actor is the expense creator. Otherwise it is stored as a pending
   * proposal (`pendingEdit`) until the creator confirms it.
   */
  updateExpense(groupId: string, expenseId: string, input: CreateExpenseInput): UpdateExpenseResult {
    const group = this.findGroup(groupId);
    const idx = group.expenses.findIndex((e) => e.id === expenseId);
    if (idx < 0) throw new HttpError(404, 'Spesa non trovata.');
    const existing = group.expenses[idx];
    const actor = input.actorMemberId;
    if (!actor || !group.members.some((m) => m.id === actor)) {
      throw new HttpError(403, 'Identificati come membro del gruppo per modificare una spesa.');
    }
    const candidate = this.buildExpense(group, input, expenseId);
    // Keep original creation data (relevant for late-joiner detection + creator rights)
    candidate.createdAt = existing.createdAt;
    candidate.createdBy = creatorOf(existing);

    if (actor === creatorOf(existing)) {
      candidate.pendingEdit = null;
      group.expenses[idx] = candidate;
      this.persist(group);
      this.emitGroup(group);
      return { group: structuredClone(group), expense: structuredClone(candidate), applied: true };
    }

    existing.pendingEdit = proposalFromExpense(candidate, actor);
    this.persist(group);
    this.emitGroup(group);
    return { group: structuredClone(group), expense: structuredClone(existing), applied: false };
  }

  /** Creator confirms a pending proposal: the proposed values become the expense. */
  confirmExpenseEdit(groupId: string, expenseId: string, actorMemberId?: string): UpdateExpenseResult {
    const group = this.findGroup(groupId);
    const expense = group.expenses.find((e) => e.id === expenseId);
    if (!expense) throw new HttpError(404, 'Spesa non trovata.');
    if (!expense.pendingEdit) throw new HttpError(400, 'Nessuna modifica in attesa per questa spesa.');
    if (actorMemberId !== creatorOf(expense)) {
      throw new HttpError(403, 'Solo chi ha creato la spesa può confermare le modifiche.');
    }
    const applied = applyProposal(expense, expense.pendingEdit);
    Object.assign(expense, applied);
    this.persist(group);
    this.emitGroup(group);
    return { group: structuredClone(group), expense: structuredClone(expense), applied: true };
  }

  /** Creator rejects a pending proposal: the expense stays unchanged. */
  rejectExpenseEdit(groupId: string, expenseId: string, actorMemberId?: string): { group: Group; expense: Expense } {
    const group = this.findGroup(groupId);
    const expense = group.expenses.find((e) => e.id === expenseId);
    if (!expense) throw new HttpError(404, 'Spesa non trovata.');
    if (!expense.pendingEdit) throw new HttpError(400, 'Nessuna modifica in attesa per questa spesa.');
    if (actorMemberId !== creatorOf(expense)) {
      throw new HttpError(403, 'Solo chi ha creato la spesa può rifiutare le modifiche proposte.');
    }
    expense.pendingEdit = null;
    this.persist(group);
    this.emitGroup(group);
    return { group: structuredClone(group), expense: structuredClone(expense) };
  }

  /** The member who proposed a change withdraws it. */
  cancelExpenseProposal(groupId: string, expenseId: string, actorMemberId?: string): { group: Group; expense: Expense } {
    const group = this.findGroup(groupId);
    const expense = group.expenses.find((e) => e.id === expenseId);
    if (!expense) throw new HttpError(404, 'Spesa non trovata.');
    if (!expense.pendingEdit) throw new HttpError(400, 'Nessuna modifica in attesa per questa spesa.');
    if (actorMemberId !== expense.pendingEdit.proposedBy) {
      throw new HttpError(403, 'Puoi annullare solo le modifiche proposte da te.');
    }
    expense.pendingEdit = null;
    this.persist(group);
    this.emitGroup(group);
    return { group: structuredClone(group), expense: structuredClone(expense) };
  }

  deleteExpense(groupId: string, expenseId: string, actorMemberId?: string): Group {
    const group = this.findGroup(groupId);
    const target = group.expenses.find((e) => e.id === expenseId);
    if (target && actorMemberId && actorMemberId !== creatorOf(target)) {
      throw new HttpError(403, 'Solo chi ha creato la spesa può eliminarla.');
    }
    const before = group.expenses.length;
    group.expenses = group.expenses.filter((e) => e.id !== expenseId);
    if (group.expenses.length === before) throw new HttpError(404, 'Spesa non trovata.');
    this.persist(group);
    this.emitGroup(group);
    return structuredClone(group);
  }

  /** Include newly joined members in existing expenses without changing their amounts. */
  bulkInclude(groupId: string, input: BulkIncludeInput): Group {
    const group = this.findGroup(groupId);
    const ids = (input.memberIds ?? []).filter((id) => group.members.some((m) => m.id === id && m.active));
    if (!ids.length) throw new HttpError(400, 'Nessun membro valido da includere.');
    const equalOnly = input.equalOnly !== false;
    const actor = input.actorMemberId && group.members.some((m) => m.id === input.actorMemberId)
      ? input.actorMemberId
      : undefined;
    let count = 0;
    for (const expense of group.expenses) {
      if (input.expenseIds && !input.expenseIds.includes(expense.id)) continue;
      if (equalOnly && expense.splitMode !== 'equal') continue;
      const isOwn = !actor || actor === creatorOf(expense);
      if (isOwn) {
        const updated = includeMembersInExpense(expense, ids);
        if (updated !== expense) {
          Object.assign(expense, updated);
          count++;
        }
      } else {
        // Expense created by someone else: turn the inclusion into a proposal for its creator.
        const baseShares = expense.pendingEdit?.shares ?? expense.shares;
        const shares = { ...baseShares };
        let changed = false;
        for (const id of ids) {
          if (!(id in shares)) {
            shares[id] = expense.splitMode === 'equal' ? 1 : 0;
            changed = true;
          }
        }
        if (changed) {
          const source = expense.pendingEdit ?? expense;
          expense.pendingEdit = proposalFromExpense(
            {
              description: source.description,
              amountCents: source.amountCents,
              payerId: source.payerId,
              date: source.date,
              category: source.category,
              splitMode: source.splitMode,
              shares,
            },
            actor,
          );
          count++;
        }
      }
    }
    if (count > 0) {
      this.persist(group);
      this.emitGroup(group);
    }
    return structuredClone(group);
  }
}
