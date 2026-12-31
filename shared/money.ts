import { isExpenseCategory } from './categories.js';
import type { Debt, Expense, ExpenseProposal, Group, Member, SplitMode } from './types.js';

export const AVATAR_COLORS = [
  '#6366f1',
  '#ec4899',
  '#14b8a6',
  '#f59e0b',
  '#8b5cf6',
  '#0ea5e9',
  '#ef4444',
  '#22c55e',
  '#f97316',
  '#06b6d4',
];

export function colorForName(name: string, members: Member[] = []): string {
  const used = new Set(members.map((m) => m.color));
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  const preferred = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  if (!used.has(preferred)) return preferred;
  return AVATAR_COLORS.find((c) => !used.has(c)) ?? preferred;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function formatMoney(cents: number, currency = 'EUR', signed = false): string {
  const value = cents / 100;
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat('it-IT', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    formatted = `${value.toFixed(2)} ${currency}`;
  }
  if (signed && cents > 0) return `+${formatted}`;
  return formatted;
}

export function parseAmountToCents(raw: string): number | null {
  let s = raw.trim().replace(/\s/g, '').replace(/€/g, '');
  if (!s) return null;
  // Support both "12,50" and "12.50", and "1.234,56"
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  }
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const cents = Math.round(Number(s) * 100);
  return Number.isFinite(cents) && cents >= 0 ? cents : null;
}

/** Largest-remainder allocation: guarantees sum(result) === totalCents. */
export function allocateWeighted(totalCents: number, weights: Record<string, number>): Record<string, number> {
  const ids = Object.keys(weights);
  if (!ids.length) return {};
  const safeWeights = ids.map((id) => ({
    id,
    w: Number.isFinite(weights[id]) && weights[id] > 0 ? weights[id] : 0,
  }));
  const sumW = safeWeights.reduce((s, x) => s + x.w, 0);
  if (sumW <= 0) return allocateEqual(totalCents, ids);

  const parts = safeWeights.map((x) => {
    const exact = (totalCents * x.w) / sumW;
    const floor = Math.floor(exact);
    return { id: x.id, floor, rem: exact - floor };
  });
  const result: Record<string, number> = {};
  for (const p of parts) result[p.id] = p.floor;
  let remaining = totalCents - parts.reduce((s, p) => s + p.floor, 0);
  const byRemainder = [...parts].sort((a, b) => b.rem - a.rem || a.id.localeCompare(b.id));
  for (let i = 0; i < byRemainder.length && remaining > 0; i++) {
    result[byRemainder[i].id] += 1;
    remaining -= 1;
  }
  return result;
}

/** Equal split with leftover cents assigned deterministically. */
export function allocateEqual(totalCents: number, ids: string[]): Record<string, number> {
  if (!ids.length) return {};
  const base = Math.floor(totalCents / ids.length);
  const leftover = totalCents - base * ids.length;
  const result: Record<string, number> = {};
  ids.forEach((id, i) => {
    result[id] = base + (i < leftover ? 1 : 0);
  });
  return result;
}

function orderedParticipants(expense: Expense, group: Group): string[] {
  const order = new Map(group.members.map((m, i) => [m.id, i]));
  return Object.keys(expense.shares).sort((a, b) => (order.get(a) ?? 999) - (order.get(b) ?? 999));
}

/** Returns the cents owed by each participant. Always sums to expense.amountCents. */
export function computeShares(expense: Expense, group: Group): Record<string, number> {
  const ids = orderedParticipants(expense, group);
  if (!ids.length) return {};
  const mode: SplitMode = expense.splitMode;

  if (mode === 'equal') {
    return allocateEqual(expense.amountCents, ids);
  }
  if (mode === 'exact') {
    const result: Record<string, number> = {};
    for (const id of ids) result[id] = Math.max(0, Math.round(Number(expense.shares[id]) || 0));
    const diff = expense.amountCents - ids.reduce((s, id) => s + result[id], 0);
    if (diff !== 0) {
      // Defensive normalization (UI prevents saving unbalanced exact splits)
      result[ids[ids.length - 1]] = Math.max(0, result[ids[ids.length - 1]] + diff);
    }
    return result;
  }
  if (mode === 'percent') {
    return allocateWeighted(expense.amountCents, Object.fromEntries(ids.map((id) => [id, Number(expense.shares[id]) || 0])));
  }
  return allocateWeighted(expense.amountCents, Object.fromEntries(ids.map((id) => [id, Number(expense.shares[id]) || 0])));
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Splits 100% equally among the given ids (2-decimal rounding, last id absorbs the remainder). */
export function equalPercents(ids: string[]): Record<string, number> {
  const result: Record<string, number> = {};
  if (!ids.length) return result;
  const base = Math.floor(10000 / ids.length) / 100;
  ids.forEach((id, i) => {
    result[id] = i === ids.length - 1 ? round2(100 - base * (ids.length - 1)) : base;
  });
  return result;
}

/**
 * Auto-balance for percent editing ("Equa" setting): after one participant's
 * percentage changes, the remaining percentage is redistributed equally among
 * the other included participants, so the total always stays at 100%.
 * Pure autocompletion aid — forcing nothing, the user can still type freely.
 */
export function equalizeOthersPercent(
  current: Record<string, number>,
  includedIds: string[],
  changedId: string,
  changedValue: number,
): Record<string, number> {
  const result: Record<string, number> = { ...current };
  const clamped = round2(Math.min(100, Math.max(0, Number.isFinite(changedValue) ? changedValue : 0)));
  result[changedId] = clamped;
  const others = includedIds.filter((id) => id !== changedId);
  if (!others.length) {
    result[changedId] = 100;
    return result;
  }
  const remaining = round2(100 - clamped);
  const base = Math.floor((remaining * 100) / others.length) / 100;
  others.forEach((id, i) => {
    result[id] = i === others.length - 1 ? round2(remaining - base * (others.length - 1)) : base;
  });
  return result;
}

const SPLIT_MODES: SplitMode[] = ['equal', 'exact', 'percent', 'shares'];

export function validateExpense(expense: Pick<Expense, 'amountCents' | 'splitMode' | 'shares' | 'payerId' | 'category'>, group: Group): string | null {
  if (!SPLIT_MODES.includes(expense.splitMode)) return 'Modalità di divisione non valida.';
  const ids = Object.keys(expense.shares);
  if (!ids.length) return 'Seleziona almeno una persona tra cui dividere la spesa.';
  if (!group.members.some((m) => m.id === expense.payerId)) return 'Seleziona chi ha pagato.';
  if (expense.amountCents <= 0) return 'Inserisci un importo maggiore di zero.';
  if (Math.round(expense.amountCents) !== expense.amountCents) return 'L’importo non è valido.';
  if (ids.some((id) => !group.members.some((m) => m.id === id))) return 'Tra i partecipanti c’è un membro non valido.';
  if (expense.category && !isExpenseCategory(expense.category)) return 'Categoria non valida.';

  if (expense.splitMode === 'exact') {
    const sum = ids.reduce((s, id) => s + (Math.round(Number(expense.shares[id]) || 0)), 0);
    if (sum !== expense.amountCents) return 'La somma degli importi personalizzati deve coincidere con il totale.';
  }
  if (expense.splitMode === 'percent') {
    const sum = ids.reduce((s, id) => s + (Number(expense.shares[id]) || 0), 0);
    if (Math.abs(sum - 100) > 0.01) return 'Le percentuali devono sommare 100%.';
  }
  if (expense.splitMode === 'shares') {
    const sum = ids.reduce((s, id) => s + (Number(expense.shares[id]) || 0), 0);
    if (sum <= 0) return 'Inserisci almeno una quota maggiore di zero.';
  }
  return null;
}

/** Positive = the member is owed money, negative = the member owes money. */
export function getBalances(group: Group): Record<string, number> {
  const balances: Record<string, number> = {};
  for (const m of group.members) balances[m.id] = 0;
  for (const e of group.expenses) {
    if (e.payerId in balances) balances[e.payerId] += e.amountCents;
    const shares = computeShares(e, group);
    for (const [memberId, cents] of Object.entries(shares)) {
      if (memberId in balances) balances[memberId] -= cents;
    }
  }
  return balances;
}

/** Greedy min-transfer settlement from debtors to creditors. */
/** Settles a list of signed balances with the classic greedy largest-first algorithm. */
function greedySettle(entries: { id: string; v: number }[]): Debt[] {
  const debtors = entries
    .filter((e) => e.v < 0)
    .map((e) => ({ id: e.id, amount: -e.v }))
    .sort((a, b) => b.amount - a.amount);
  const creditors = entries
    .filter((e) => e.v > 0)
    .map((e) => ({ id: e.id, amount: e.v }))
    .sort((a, b) => b.amount - a.amount);

  const debts: Debt[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = Math.min(debtors[i].amount, creditors[j].amount);
    if (amount > 0) debts.push({ from: debtors[i].id, to: creditors[j].id, amountCents: amount });
    debtors[i].amount -= amount;
    creditors[j].amount -= amount;
    if (debtors[i].amount === 0) i++;
    if (creditors[j].amount === 0) j++;
  }
  return debts;
}

/**
 * Settles balances with the minimum possible number of money movements.
 *
 * Transfers = (non-zero balances) - (number of independent zero-sum subsets),
 * so minimizing movements means partitioning members into the maximum number
 * of zero-sum groups. For up to 14 non-zero balances this is solved exactly
 * with a subset DP; larger groups fall back to the greedy algorithm (still
 * correct, just possibly one or two transfers above the optimum).
 */
export function simplifyDebts(balances: Record<string, number>): Debt[] {
  const entries = Object.entries(balances)
    .filter(([, v]) => v !== 0)
    .map(([id, v]) => ({ id, v }));
  if (!entries.length) return [];

  const total = entries.reduce((sum, e) => sum + e.v, 0);
  if (total !== 0 || entries.length > 14) return greedySettle(entries);

  const n = entries.length;
  const size = 1 << n;
  const maskSums = new Float64Array(size);
  for (let mask = 1; mask < size; mask++) {
    const lsb = mask & -mask;
    const bit = Math.log2(lsb);
    maskSums[mask] = maskSums[mask ^ lsb] + entries[bit].v;
  }
  const zeroMasks: number[] = [];
  for (let mask = 1; mask < size; mask++) if (maskSums[mask] === 0) zeroMasks.push(mask);

  const memo = new Map<number, number>();
  const choice = new Map<number, number>();
  const solve = (mask: number): number => {
    if (mask === 0) return 0;
    const hit = memo.get(mask);
    if (hit !== undefined) return hit;
    const lsb = mask & -mask; // always include the lowest member to avoid redundant partitions
    let best = 0;
    let bestSub = mask;
    for (const sub of zeroMasks) {
      if ((sub & mask) !== sub) continue;
      if (!(sub & lsb)) continue;
      const value = 1 + solve(mask ^ sub);
      if (value > best) {
        best = value;
        bestSub = sub;
      }
    }
    memo.set(mask, best);
    choice.set(mask, bestSub);
    return best;
  };

  const full = size - 1;
  solve(full);
  const subsets: number[] = [];
  for (let rest = full; rest !== 0; ) {
    const sub = choice.get(rest) ?? rest;
    subsets.push(sub);
    rest ^= sub;
  }
  return subsets.flatMap((mask) =>
    greedySettle(entries.filter((_, i) => (mask & (1 << i)) !== 0)),
  );
}

/**
 * Smart payer suggestion: the active member with the lowest balance (the one
 * who currently owes the most, if any). If they front the next expense, their
 * debt shrinks immediately and fewer money movements are needed overall.
 * Ties resolve to the earliest member. Optionally ignores one expense (e.g.
 * the one being edited).
 */
export function suggestPayer(group: Group, excludeExpenseId?: string): string | null {
  const source =
    excludeExpenseId && group.expenses.some((e) => e.id === excludeExpenseId)
      ? { ...group, expenses: group.expenses.filter((e) => e.id !== excludeExpenseId) }
      : group;
  const balances = getBalances(source);
  let best: string | null = null;
  let bestBalance = Infinity;
  for (const m of group.members) {
    if (!m.active) continue;
    const bal = balances[m.id] ?? 0;
    if (bal < bestBalance) {
      bestBalance = bal;
      best = m.id;
    }
  }
  return best;
}

/** The member who created the expense (falls back to the payer for legacy records). */
export function creatorOf(expense: Pick<Expense, 'createdBy' | 'payerId'>): string {
  return expense.createdBy || expense.payerId;
}

/** Builds a confirmation proposal snapshot from an expense-shaped input. */
export function proposalFromExpense(
  fields: Pick<Expense, 'description' | 'amountCents' | 'payerId' | 'date' | 'category' | 'splitMode' | 'shares'>,
  proposedBy: string,
): ExpenseProposal {
  return { ...fields, shares: { ...fields.shares }, proposedBy, proposedAt: new Date().toISOString() };
}

/** Applies a confirmed proposal to an expense, clearing the pending state. */
export function applyProposal(expense: Expense, proposal: ExpenseProposal): Expense {
  return {
    ...expense,
    description: proposal.description,
    amountCents: proposal.amountCents,
    payerId: proposal.payerId,
    date: proposal.date,
    category: proposal.category,
    splitMode: proposal.splitMode,
    shares: { ...proposal.shares },
    pendingEdit: null,
    updatedAt: new Date().toISOString(),
  };
}

/** Members who joined after an expense was created and are not part of it. */
export function getLateJoiners(group: Group, expense: Expense): Member[] {
  const created = new Date(expense.createdAt).getTime();
  return group.members.filter(
    (m) => m.active && m.joinedAt && new Date(m.joinedAt).getTime() > created && !(m.id in expense.shares),
  );
}

/** Expenses that exclude at least one member who joined after the expense was created. */
export function getExpensesMissingLateJoiners(group: Group): Expense[] {
  return group.expenses.filter((e) => getLateJoiners(group, e).length > 0);
}

/** Adds members to an expense, preserving the split mode. For equal splits shares remain 1 each. */
export function includeMembersInExpense(expense: Expense, memberIds: string[]): Expense {
  const shares = { ...expense.shares };
  let changed = false;
  for (const id of memberIds) {
    if (!(id in shares)) {
      shares[id] = expense.splitMode === 'equal' ? 1 : 0;
      changed = true;
    }
  }
  if (!changed) return expense;
  return { ...expense, shares, updatedAt: new Date().toISOString() };
}

export function makeId(prefix = ''): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return prefix ? `${prefix}_${hex}` : hex;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function makeJoinCode(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

export function todayISO(): string {
  const d = new Date();
  const offset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 10);
}

export function formatDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short' }).format(d);
}
