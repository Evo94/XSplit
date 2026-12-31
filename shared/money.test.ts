import { describe, expect, it } from 'vitest';
import { categoryDef, isExpenseCategory, suggestCategory } from './categories.js';
import {
  allocateEqual,
  applyProposal,
  creatorOf,
  allocateWeighted,
  computeShares,
  getBalances,
  getLateJoiners,
  includeMembersInExpense,
  parseAmountToCents,
  simplifyDebts,
  validateExpense,
} from './money.js';
import type { Expense, Group, Member } from './types.js';

function member(id: string, name: string, joinedAt: string): Member {
  return { id, name, color: '#000000', joinedAt, active: true };
}

function expense(partial: Partial<Expense>): Expense {
  return {
    id: 'e1',
    description: 'Test',
    amountCents: 3000,
    payerId: 'a',
    date: '2026-01-01',
    category: 'altro',
    createdBy: 'a',
    splitMode: 'equal',
    shares: { a: 1, b: 1, c: 1 },
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    ...partial,
  };
}

describe('parseAmountToCents', () => {
  it('parses italian and international formats', () => {
    expect(parseAmountToCents('12,50')).toBe(1250);
    expect(parseAmountToCents('12.50')).toBe(1250);
    expect(parseAmountToCents('1.234,56')).toBe(123456);
    expect(parseAmountToCents('7')).toBe(700);
    expect(parseAmountToCents(' 9,9 ')).toBe(990);
  });
  it('rejects invalid input', () => {
    expect(parseAmountToCents('')).toBeNull();
    expect(parseAmountToCents('abc')).toBeNull();
    expect(parseAmountToCents('-5')).toBeNull();
  });
});

describe('allocations always sum to total', () => {
  it('allocateEqual distributes leftover cents deterministically', () => {
    const result = allocateEqual(1000, ['a', 'b', 'c']);
    expect(result).toEqual([334, 333, 333].reduce((acc, v, i) => ({ ...acc, [['a', 'b', 'c'][i]]: v }), {}));
    expect(Object.values(result).reduce((s, v) => s + v, 0)).toBe(1000);
  });
  it('allocateWeighted respects proportions and sums exactly', () => {
    const result = allocateWeighted(1001, { a: 1, b: 2 });
    expect(Object.values(result).reduce((s, v) => s + v, 0)).toBe(1001);
    expect(result.b).toBeGreaterThan(result.a * 1.9);
  });
});

describe('computeShares', () => {
  const group: Group = {
    id: 'g1',
    name: 'Test',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [
      member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
      member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
      member('c', 'Sara', '2026-01-01T09:00:00.000Z'),
    ],
    expenses: [],
  };

  it('equal split', () => {
    expect(computeShares(expense({}), group)).toEqual({ a: 1000, b: 1000, c: 1000 });
  });

  it('percent split uses largest remainder', () => {
    const shares = computeShares(
      expense({ splitMode: 'percent', amountCents: 1000, shares: { a: 33.33, b: 33.33, c: 33.34 } }),
      group,
    );
    expect(Object.values(shares).reduce((s, v) => s + v, 0)).toBe(1000);
  });

  it('exact split keeps entered amounts', () => {
    const shares = computeShares(
      expense({ splitMode: 'exact', amountCents: 3000, shares: { a: 500, b: 2500 } }),
      group,
    );
    expect(shares).toEqual({ a: 500, b: 2500 });
  });
});

describe('balances and simplified debts', () => {
  it('computes who owes whom with minimal transfers', () => {
    const group: Group = {
      id: 'g1',
      name: 'Test',
      currency: 'EUR',
      joinCode: 'ABC123',
      createdAt: '2026-01-01T09:00:00.000Z',
      members: [
        member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
        member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
        member('c', 'Sara', '2026-01-01T09:00:00.000Z'),
      ],
      expenses: [expense({})],
    };
    const balances = getBalances(group);
    expect(balances).toEqual({ a: 2000, b: -1000, c: -1000 });
    const debts = simplifyDebts(balances);
    expect(debts).toHaveLength(2);
    expect(debts.every((d) => d.to === 'a')).toBe(true);
    expect(debts.reduce((s, d) => s + d.amountCents, 0)).toBe(2000);
  });

  it('no debts when everyone is even', () => {
    expect(simplifyDebts({ a: 0, b: 0 })).toEqual([]);
  });
});

describe('late joiners', () => {
  const group: Group = {
    id: 'g1',
    name: 'Test',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [
      member('a', 'Anna', '2026-01-01T09:00:00.000Z'),
      member('b', 'Marco', '2026-01-01T09:00:00.000Z'),
      member('d', 'Luca', '2026-06-01T09:00:00.000Z'),
    ],
    expenses: [],
  };

  it('detects members who joined after the expense and are not included', () => {
    const e = expense({ shares: { a: 1, b: 1 } });
    expect(getLateJoiners(group, e).map((m) => m.id)).toEqual(['d']);
  });

  it('does not flag members who already participate', () => {
    const e = expense({ shares: { a: 1, b: 1, d: 0 } });
    expect(getLateJoiners(group, e)).toEqual([]);
  });

  it('includeMembersInExpense adds equal weight 1 / custom weight 0 without mutating original', () => {
    const e = expense({ shares: { a: 1, b: 1 } });
    const updated = includeMembersInExpense(e, ['d']);
    expect(updated.shares.d).toBe(1);
    expect(e.shares.d).toBeUndefined();
    const custom = includeMembersInExpense(expense({ splitMode: 'percent', shares: { a: 50, b: 50 } }), ['d']);
    expect(custom.shares.d).toBe(0);
  });
});

describe('validateExpense', () => {
  const group: Group = {
    id: 'g1',
    name: 'Test',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [member('a', 'Anna', '2026-01-01T09:00:00.000Z'), member('b', 'Marco', '2026-01-01T09:00:00.000Z')],
    expenses: [],
  };

  it('accepts a valid equal expense', () => {
    expect(validateExpense({ amountCents: 1000, payerId: 'a', splitMode: 'equal', shares: { a: 1, b: 1 }, category: 'altro' as const }, group)).toBeNull();
  });

  it('rejects unbalanced exact amounts', () => {
    const error = validateExpense(
      { amountCents: 1000, payerId: 'a', splitMode: 'exact', shares: { a: 400, b: 400 }, category: 'altro' as const },
      group,
    );
    expect(error).toMatch(/somma/i);
  });

  it('rejects percentages that do not sum to 100', () => {
    const error = validateExpense(
      { amountCents: 1000, payerId: 'a', splitMode: 'percent', shares: { a: 60, b: 60 }, category: 'altro' as const },
      group,
    );
    expect(error).toMatch(/100%/);
  });

  it('rejects unknown payer', () => {
    const error = validateExpense(
      { amountCents: 1000, payerId: 'zzz', splitMode: 'equal', shares: { a: 1 }, category: 'altro' as const },
      group,
    );
    expect(error).toBeTruthy();
  });
});

describe('categories', () => {
  it('recognizes valid category ids', () => {
    expect(isExpenseCategory('ristorante')).toBe(true);
    expect(isExpenseCategory('altro')).toBe(true);
    expect(isExpenseCategory('boh')).toBe(false);
    expect(isExpenseCategory(undefined)).toBe(false);
  });

  it('falls back to altro for unknown categories', () => {
    expect(categoryDef('inesistente').id).toBe('altro');
    expect(categoryDef(undefined).id).toBe('altro');
  });

  it('suggests categories from descriptions', () => {
    expect(suggestCategory('Cena in pizzeria')).toBe('ristorante');
    expect(suggestCategory('Spesa al supermercato')).toBe('alimentari');
    expect(suggestCategory('Benzina e autostrada')).toBe('trasporto');
    expect(suggestCategory('Hotel a Roma')).toBe('alloggio');
    expect(suggestCategory('Bolletta della luce')).toBe('bollette');
    expect(suggestCategory('Cinema e biglietti')).toBe('divertimento');
    expect(suggestCategory('Qualcosa di ignoto')).toBe('altro');
  });

  it('validateExpense rejects an unknown category', () => {
    const group: Group = {
      id: 'g1', name: 'Test', currency: 'EUR', joinCode: 'ABC123',
      createdAt: '2026-01-01T09:00:00.000Z',
      members: [member('a', 'Anna', '2026-01-01T09:00:00.000Z')],
      expenses: [],
    };
    const error = validateExpense(
      { amountCents: 1000, payerId: 'a', splitMode: 'equal', shares: { a: 1 }, category: 'boh' as never },
      group,
    );
    expect(error).toMatch(/categoria/i);
  });
});

describe('creator confirmation workflow helpers', () => {
  it('creatorOf returns createdBy and falls back to payerId for legacy records', () => {
    expect(creatorOf({ createdBy: 'c', payerId: 'a' })).toBe('c');
    expect(creatorOf({ createdBy: '', payerId: 'a' })).toBe('a');
  });

  it('applyProposal replaces fields, clears pending and keeps creator', () => {
    const base = expense({ createdBy: 'a', pendingEdit: null });
    const applied = applyProposal(base, {
      description: 'Nuova',
      amountCents: 5000,
      payerId: 'b',
      date: '2026-02-02',
      category: 'trasporto',
      splitMode: 'equal',
      shares: { a: 1, b: 1 },
      proposedBy: 'b',
      proposedAt: '2026-02-01T10:00:00.000Z',
    });
    expect(applied.description).toBe('Nuova');
    expect(applied.amountCents).toBe(5000);
    expect(applied.createdBy).toBe('a');
    expect(applied.pendingEdit).toBeNull();
  });
});
