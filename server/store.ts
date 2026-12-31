import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { colorForName, includeMembersInExpense, makeId, makeJoinCode, todayISO, validateExpense } from '../shared/money.js';
import type {
  AddMemberInput,
  BulkIncludeInput,
  CreateExpenseInput,
  CreateGroupInput,
  Expense,
  Group,
  GroupSummary,
  Member,
} from '../shared/types.js';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

interface Database {
  groups: Group[];
}

export class Store extends EventEmitter {
  private db: Database;
  private readonly file: string;

  constructor(file?: string) {
    super();
    this.file = file ?? join(process.env.XSPLIT_DATA_DIR ?? join(process.cwd(), 'data'), 'xsplit.json');
    this.db = this.load();
  }

  private load(): Database {
    if (!existsSync(this.file)) return { groups: [] };
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Database;
      return { groups: Array.isArray(parsed.groups) ? parsed.groups : [] };
    } catch {
      return { groups: [] };
    }
  }

  private persist(): void {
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
    this.persist();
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
      this.persist();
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
    this.persist();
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
    this.persist();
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
      splitMode: input.splitMode,
      shares: input.shares,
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
    this.persist();
    this.emitGroup(group);
    return { group: structuredClone(group), expense: structuredClone(expense) };
  }

  updateExpense(groupId: string, expenseId: string, input: CreateExpenseInput): { group: Group; expense: Expense } {
    const group = this.findGroup(groupId);
    const idx = group.expenses.findIndex((e) => e.id === expenseId);
    if (idx < 0) throw new HttpError(404, 'Spesa non trovata.');
    const expense = this.buildExpense(group, input, expenseId);
    // Keep original creation timestamp (relevant for late-joiner detection)
    expense.createdAt = group.expenses[idx].createdAt;
    group.expenses[idx] = expense;
    this.persist();
    this.emitGroup(group);
    return { group: structuredClone(group), expense: structuredClone(expense) };
  }

  deleteExpense(groupId: string, expenseId: string): Group {
    const group = this.findGroup(groupId);
    const before = group.expenses.length;
    group.expenses = group.expenses.filter((e) => e.id !== expenseId);
    if (group.expenses.length === before) throw new HttpError(404, 'Spesa non trovata.');
    this.persist();
    this.emitGroup(group);
    return structuredClone(group);
  }

  /** Include newly joined members in existing expenses without changing their amounts. */
  bulkInclude(groupId: string, input: BulkIncludeInput): Group {
    const group = this.findGroup(groupId);
    const ids = (input.memberIds ?? []).filter((id) => group.members.some((m) => m.id === id && m.active));
    if (!ids.length) throw new HttpError(400, 'Nessun membro valido da includere.');
    const equalOnly = input.equalOnly !== false;
    let count = 0;
    for (const expense of group.expenses) {
      if (input.expenseIds && !input.expenseIds.includes(expense.id)) continue;
      if (equalOnly && expense.splitMode !== 'equal') continue;
      const updated = includeMembersInExpense(expense, ids);
      if (updated !== expense) {
        Object.assign(expense, updated);
        count++;
      }
    }
    if (count > 0) {
      this.persist();
      this.emitGroup(group);
    }
    return structuredClone(group);
  }
}
