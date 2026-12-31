import { Capacitor } from '@capacitor/core';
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

export type ProviderMode = 'remote' | 'local';

export interface DataProvider {
  mode: ProviderMode;
  listGroups(): Promise<GroupSummary[]>;
  getGroupByCode(code: string): Promise<Group>;
  getGroup(groupId: string): Promise<Group>;
  createGroup(input: CreateGroupInput): Promise<{ group: Group; member: Member }>;
  addMember(groupId: string, input: AddMemberInput): Promise<{ group: Group; member: Member }>;
  updateMember(groupId: string, memberId: string, patch: { name?: string; active?: boolean }): Promise<Group>;
  createExpense(groupId: string, input: CreateExpenseInput): Promise<{ group: Group; expense: Expense }>;
  updateExpense(groupId: string, expenseId: string, input: CreateExpenseInput): Promise<UpdateExpenseResult>;
  confirmExpenseEdit(groupId: string, expenseId: string, actorMemberId: string): Promise<UpdateExpenseResult>;
  rejectExpenseEdit(groupId: string, expenseId: string, actorMemberId: string): Promise<{ group: Group; expense: Expense }>;
  cancelExpenseProposal(groupId: string, expenseId: string, actorMemberId: string): Promise<{ group: Group; expense: Expense }>;
  deleteExpense(groupId: string, expenseId: string, actorMemberId?: string): Promise<Group>;
  bulkInclude(groupId: string, input: BulkIncludeInput): Promise<Group>;
  subscribe(groupId: string, onChange: (group: Group) => void): () => void;
}

const SERVER_URL_KEY = 'xsplit.serverUrl';

export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

export function getServerUrl(): string | null {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY);
    if (saved !== null) return saved.trim().replace(/\/$/, '') || null;
  } catch {
    /* ignore */
  }
  return isNative() ? null : window.location.origin;
}

export function setServerUrl(url: string | null): void {
  const clean = url?.trim().replace(/\/$/, '') || null;
  if (clean) localStorage.setItem(SERVER_URL_KEY, clean);
  else localStorage.removeItem(SERVER_URL_KEY);
}

export class RemoteProvider implements DataProvider {
  mode: ProviderMode = 'remote';
  private eventSources = new Map<string, EventSource>();

  constructor(private baseUrl = '') {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
      });
    } catch {
      throw new Error('Impossibile contattare il server XSplit. Controlla la connessione o l’indirizzo impostato.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Errore ${res.status}`);
    return data as T;
  }

  listGroups() {
    return this.request<{ groups: GroupSummary[] }>('/api/groups').then((r) => r.groups);
  }
  getGroupByCode(code: string) {
    return this.request<{ group: Group }>(`/api/join/${encodeURIComponent(code.trim().toUpperCase())}`).then((r) => r.group);
  }
  getGroup(groupId: string) {
    return this.request<{ group: Group }>(`/api/groups/${encodeURIComponent(groupId)}`).then((r) => r.group);
  }
  createGroup(input: CreateGroupInput) {
    return this.request<{ group: Group; member: Member }>('/api/groups', { method: 'POST', body: JSON.stringify(input) });
  }
  addMember(groupId: string, input: AddMemberInput) {
    return this.request<{ group: Group; member: Member }>(`/api/groups/${groupId}/members`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  updateMember(groupId: string, memberId: string, patch: { name?: string; active?: boolean }) {
    return this.request<{ group: Group }>(`/api/groups/${groupId}/members/${memberId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }).then((r) => r.group);
  }
  createExpense(groupId: string, input: CreateExpenseInput) {
    return this.request<{ group: Group; expense: Expense }>(`/api/groups/${groupId}/expenses`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
  updateExpense(groupId: string, expenseId: string, input: CreateExpenseInput) {
    return this.request<UpdateExpenseResult>(`/api/groups/${groupId}/expenses/${expenseId}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }
  confirmExpenseEdit(groupId: string, expenseId: string, actorMemberId: string) {
    return this.request<UpdateExpenseResult>(`/api/groups/${groupId}/expenses/${expenseId}/confirm-edit`, {
      method: 'POST',
      body: JSON.stringify({ actorMemberId }),
    });
  }
  rejectExpenseEdit(groupId: string, expenseId: string, actorMemberId: string) {
    return this.request<{ group: Group; expense: Expense }>(`/api/groups/${groupId}/expenses/${expenseId}/reject-edit`, {
      method: 'POST',
      body: JSON.stringify({ actorMemberId }),
    });
  }
  cancelExpenseProposal(groupId: string, expenseId: string, actorMemberId: string) {
    return this.request<{ group: Group; expense: Expense }>(`/api/groups/${groupId}/expenses/${expenseId}/cancel-proposal`, {
      method: 'POST',
      body: JSON.stringify({ actorMemberId }),
    });
  }
  deleteExpense(groupId: string, expenseId: string, actorMemberId?: string) {
    const qs = actorMemberId ? `?actorMemberId=${encodeURIComponent(actorMemberId)}` : '';
    return this.request<{ group: Group }>(`/api/groups/${groupId}/expenses/${expenseId}${qs}`, { method: 'DELETE' }).then(
      (r) => r.group,
    );
  }
  bulkInclude(groupId: string, input: BulkIncludeInput) {
    return this.request<{ group: Group }>(`/api/groups/${groupId}/expenses/include`, {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.group);
  }

  subscribe(groupId: string, onChange: (group: Group) => void): () => void {
    try {
      const es = new EventSource(`${this.baseUrl}/api/groups/${encodeURIComponent(groupId)}/events`);
      es.addEventListener('group', (ev) => {
        try {
          onChange(JSON.parse((ev as MessageEvent).data) as Group);
        } catch {
          /* ignore malformed event */
        }
      });
      this.eventSources.set(groupId, es);
      return () => {
        es.close();
        this.eventSources.delete(groupId);
      };
    } catch {
      return () => {};
    }
  }
}

interface LocalDb {
  groups: Group[];
}

const LOCAL_KEY = 'xsplit.local.db';

export class LocalProvider implements DataProvider {
  mode: ProviderMode = 'local';
  private listeners = new Map<string, Set<(group: Group) => void>>();

  private load(): LocalDb {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (!raw) return { groups: [] };
      const parsed = JSON.parse(raw) as LocalDb;
      return { groups: Array.isArray(parsed.groups) ? parsed.groups : [] };
    } catch {
      return { groups: [] };
    }
  }

  private save(db: LocalDb, changedGroup?: Group): void {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(db));
    if (changedGroup) {
      for (const cb of this.listeners.get(changedGroup.id) ?? []) cb(structuredClone(changedGroup));
    }
  }

  private find(db: LocalDb, groupId: string): Group {
    const g = db.groups.find((x) => x.id === groupId);
    if (!g) throw new Error('Gruppo non trovato.');
    return g;
  }

  private clone<T>(x: T): T {
    return structuredClone(x);
  }

  listGroups(): Promise<GroupSummary[]> {
    const db = this.load();
    return Promise.resolve(
      db.groups
        .map((g) => ({
          id: g.id,
          name: g.name,
          currency: g.currency,
          joinCode: g.joinCode,
          createdAt: g.createdAt,
          memberCount: g.members.filter((m) => m.active).length,
          expenseCount: g.expenses.length,
          totalCents: g.expenses.reduce((s, e) => s + e.amountCents, 0),
        }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  }
  getGroupByCode(code: string): Promise<Group> {
    const db = this.load();
    const g = db.groups.find((x) => x.joinCode.toUpperCase() === code.trim().toUpperCase());
    if (!g) throw new Error('Codice gruppo non valido.');
    return Promise.resolve(this.clone(g));
  }
  getGroup(groupId: string): Promise<Group> {
    return Promise.resolve(this.clone(this.find(this.load(), groupId)));
  }
  createGroup(input: CreateGroupInput): Promise<{ group: Group; member: Member }> {
    if (!input.name?.trim()) throw new Error('Inserisci un nome per il gruppo.');
    if (!input.creatorName?.trim()) throw new Error('Inserisci il tuo nome.');
    const db = this.load();
    const now = new Date().toISOString();
    const member: Member = {
      id: makeId('m'),
      name: input.creatorName.trim(),
      color: colorForName(input.creatorName.trim()),
      joinedAt: now,
      active: true,
    };
    let joinCode = makeJoinCode();
    while (db.groups.some((g) => g.joinCode === joinCode)) joinCode = makeJoinCode();
    const group: Group = {
      id: makeId('g'),
      name: input.name.trim(),
      currency: input.currency || 'EUR',
      joinCode,
      createdAt: now,
      members: [member],
      expenses: [],
    };
    db.groups.push(group);
    this.save(db, group);
    return Promise.resolve({ group: this.clone(group), member: this.clone(member) });
  }
  addMember(groupId: string, input: AddMemberInput): Promise<{ group: Group; member: Member }> {
    const db = this.load();
    const group = this.find(db, groupId);
    const name = input.name?.trim();
    if (!name) throw new Error('Inserisci il tuo nome per entrare nel gruppo.');
    const existing = group.members.find((m) => m.name.toLowerCase() === name.toLowerCase() && !m.active);
    if (existing) {
      existing.active = true;
      existing.joinedAt = new Date().toISOString();
      existing.name = name;
      this.save(db, group);
      return Promise.resolve({ group: this.clone(group), member: this.clone(existing) });
    }
    const member: Member = {
      id: makeId('m'),
      name,
      color: colorForName(name, group.members),
      joinedAt: new Date().toISOString(),
      active: true,
    };
    group.members.push(member);
    this.save(db, group);
    return Promise.resolve({ group: this.clone(group), member: this.clone(member) });
  }
  updateMember(groupId: string, memberId: string, patch: { name?: string; active?: boolean }): Promise<Group> {
    const db = this.load();
    const group = this.find(db, groupId);
    const member = group.members.find((m) => m.id === memberId);
    if (!member) throw new Error('Membro non trovato.');
    if (patch.name !== undefined) {
      if (!patch.name.trim()) throw new Error('Il nome non può essere vuoto.');
      member.name = patch.name.trim();
    }
    if (patch.active !== undefined) {
      if (!patch.active && group.members.filter((m) => m.active).length <= 1) {
        throw new Error('Il gruppo deve avere almeno un membro attivo.');
      }
      member.active = patch.active;
    }
    this.save(db, group);
    return Promise.resolve(this.clone(group));
  }
  createExpense(groupId: string, input: CreateExpenseInput): Promise<{ group: Group; expense: Expense }> {
    const db = this.load();
    const group = this.find(db, groupId);
    const now = new Date().toISOString();
    const expense: Expense = {
      ...input,
      description: input.description?.trim() || 'Spesa',
      category: input.category ?? 'altro',
      createdBy: group.members.some((m) => m.id === input.actorMemberId) ? (input.actorMemberId as string) : input.payerId,
      pendingEdit: null,
      date: input.date || todayISO(),
      id: makeId('e'),
      createdAt: now,
      updatedAt: now,
    };
    const error = validateExpense(expense, group);
    if (error) throw new Error(error);
    group.expenses.push(expense);
    this.save(db, group);
    return Promise.resolve({ group: this.clone(group), expense: this.clone(expense) });
  }
  updateExpense(groupId: string, expenseId: string, input: CreateExpenseInput): Promise<UpdateExpenseResult> {
    const db = this.load();
    const group = this.find(db, groupId);
    const idx = group.expenses.findIndex((e) => e.id === expenseId);
    if (idx < 0) throw new Error('Spesa non trovata.');
    const existing = group.expenses[idx];
    existing.createdBy = existing.createdBy || existing.payerId;
    const actor = input.actorMemberId;
    if (!actor || !group.members.some((m) => m.id === actor)) {
      throw new Error('Identificati come membro del gruppo per modificare una spesa.');
    }
    const candidate: Expense = {
      ...input,
      description: input.description?.trim() || 'Spesa',
      category: input.category ?? 'altro',
      createdBy: creatorOf(existing),
      pendingEdit: null,
      date: input.date || todayISO(),
      id: expenseId,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    const error = validateExpense(candidate, group);
    if (error) throw new Error(error);
    if (actor === creatorOf(existing)) {
      group.expenses[idx] = candidate;
      this.save(db, group);
      return Promise.resolve({ group: this.clone(group), expense: this.clone(candidate), applied: true });
    }
    existing.pendingEdit = proposalFromExpense(candidate, actor);
    this.save(db, group);
    return Promise.resolve({ group: this.clone(group), expense: this.clone(existing), applied: false });
  }
  confirmExpenseEdit(groupId: string, expenseId: string, actorMemberId: string): Promise<UpdateExpenseResult> {
    const db = this.load();
    const group = this.find(db, groupId);
    const expense = group.expenses.find((e) => e.id === expenseId);
    if (!expense) throw new Error('Spesa non trovata.');
    if (!expense.pendingEdit) throw new Error('Nessuna modifica in attesa per questa spesa.');
    if (actorMemberId !== creatorOf(expense)) throw new Error('Solo chi ha creato la spesa può confermare le modifiche.');
    Object.assign(expense, applyProposal(expense, expense.pendingEdit));
    this.save(db, group);
    return Promise.resolve({ group: this.clone(group), expense: this.clone(expense), applied: true });
  }
  rejectExpenseEdit(groupId: string, expenseId: string, actorMemberId: string): Promise<{ group: Group; expense: Expense }> {
    const db = this.load();
    const group = this.find(db, groupId);
    const expense = group.expenses.find((e) => e.id === expenseId);
    if (!expense) throw new Error('Spesa non trovata.');
    if (!expense.pendingEdit) throw new Error('Nessuna modifica in attesa per questa spesa.');
    if (actorMemberId !== creatorOf(expense)) throw new Error('Solo chi ha creato la spesa può rifiutare le modifiche proposte.');
    expense.pendingEdit = null;
    this.save(db, group);
    return Promise.resolve({ group: this.clone(group), expense: this.clone(expense) });
  }
  cancelExpenseProposal(groupId: string, expenseId: string, actorMemberId: string): Promise<{ group: Group; expense: Expense }> {
    const db = this.load();
    const group = this.find(db, groupId);
    const expense = group.expenses.find((e) => e.id === expenseId);
    if (!expense) throw new Error('Spesa non trovata.');
    if (!expense.pendingEdit) throw new Error('Nessuna modifica in attesa per questa spesa.');
    if (actorMemberId !== expense.pendingEdit.proposedBy) throw new Error('Puoi annullare solo le modifiche proposte da te.');
    expense.pendingEdit = null;
    this.save(db, group);
    return Promise.resolve({ group: this.clone(group), expense: this.clone(expense) });
  }
  deleteExpense(groupId: string, expenseId: string, actorMemberId?: string): Promise<Group> {
    const db = this.load();
    const group = this.find(db, groupId);
    const target = group.expenses.find((e) => e.id === expenseId);
    if (target && actorMemberId && actorMemberId !== creatorOf(target)) {
      throw new Error('Solo chi ha creato la spesa può eliminarla.');
    }
    const before = group.expenses.length;
    group.expenses = group.expenses.filter((e) => e.id !== expenseId);
    if (group.expenses.length === before) throw new Error('Spesa non trovata.');
    this.save(db, group);
    return Promise.resolve(this.clone(group));
  }
  bulkInclude(groupId: string, input: BulkIncludeInput): Promise<Group> {
    const db = this.load();
    const group = this.find(db, groupId);
    const ids = (input.memberIds ?? []).filter((id) => group.members.some((m) => m.id === id && m.active));
    if (!ids.length) throw new Error('Nessun membro valido da includere.');
    const equalOnly = input.equalOnly !== false;
    const actor = input.actorMemberId && group.members.some((m) => m.id === input.actorMemberId)
      ? input.actorMemberId
      : undefined;
    let count = 0;
    for (const expense of group.expenses) {
      if (input.expenseIds && !input.expenseIds.includes(expense.id)) continue;
      if (equalOnly && expense.splitMode !== 'equal') continue;
      if (!actor || actor === creatorOf(expense)) {
        const updated = includeMembersInExpense(expense, ids);
        if (updated !== expense) {
          Object.assign(expense, updated);
          count++;
        }
      } else {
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
    if (count > 0) this.save(db, group);
    return Promise.resolve(this.clone(group));
  }
  subscribe(groupId: string, onChange: (group: Group) => void): () => void {
    if (!this.listeners.has(groupId)) this.listeners.set(groupId, new Set());
    this.listeners.get(groupId)!.add(onChange);
    return () => this.listeners.get(groupId)?.delete(onChange);
  }
}

let activeProvider: DataProvider | null = null;

export async function initProvider(): Promise<{ provider: DataProvider; fallback: boolean }> {
  const url = getServerUrl();
  if (url) {
    const remote = new RemoteProvider(url);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(`${url}/api/health`, { signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        activeProvider = remote;
        return { provider: remote, fallback: false };
      }
    } catch {
      /* fall back to local mode */
    }
    if (!isNative()) setServerUrl(null);
  }
  activeProvider = new LocalProvider();
  return { provider: activeProvider, fallback: url !== null };
}

export function getProvider(): DataProvider {
  if (!activeProvider) activeProvider = new LocalProvider();
  return activeProvider;
}

export async function switchProvider(url: string | null): Promise<DataProvider> {
  setServerUrl(url);
  const { provider } = await initProvider();
  return provider;
}
