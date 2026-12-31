import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Store } from './store.js';
import { TursoPersistence } from './turso.js';
import type { Group } from '../shared/types.js';

let dir: string;
let url: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'xsplit-turso-test-'));
  // Local libSQL file: same client/code path as the Turso cloud database.
  url = `file:${join(dir, 'test.db')}`;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function sampleGroup(): Group {
  return {
    id: 'g_test123',
    name: 'Viaggio',
    currency: 'EUR',
    joinCode: 'ABC123',
    createdAt: '2026-01-01T09:00:00.000Z',
    members: [
      { id: 'm_a', name: 'Anna', color: '#6366f1', joinedAt: '2026-01-01T09:00:00.000Z', active: true },
      { id: 'm_b', name: 'Marco', color: '#ec4899', joinedAt: '2026-01-01T10:00:00.000Z', active: false },
    ],
    expenses: [
      {
        id: 'e_1',
        description: 'Cena',
        amountCents: 4000,
        payerId: 'm_a',
        date: '2026-01-02',
        category: 'ristorante',
        createdBy: 'm_a',
        pendingEdit: {
          description: 'Cena con proposta',
          amountCents: 4500,
          payerId: 'm_b',
          date: '2026-01-02',
          category: 'ristorante',
          splitMode: 'equal',
          shares: { m_a: 1, m_b: 1 },
          proposedBy: 'm_b',
          proposedAt: '2026-01-05T10:00:00.000Z',
        },
        splitMode: 'equal',
        shares: { m_a: 1, m_b: 1 },
        createdAt: '2026-01-02T20:00:00.000Z',
        updatedAt: '2026-01-02T20:00:00.000Z',
      },
      {
        id: 'e_2',
        description: 'Benzina',
        amountCents: 3000,
        payerId: 'm_b',
        date: '2026-01-03',
        category: 'trasporto',
        createdBy: 'm_b',
        pendingEdit: null,
        splitMode: 'percent',
        shares: { m_a: 60, m_b: 40 },
        createdAt: '2026-01-03T09:00:00.000Z',
        updatedAt: '2026-01-03T09:00:00.000Z',
      },
    ],
  };
}

describe('TursoPersistence (libSQL)', () => {
  it('round-trips a group with members, expenses, shares and categories', async () => {
    const writer = new TursoPersistence(url);
    const group = sampleGroup();
    await writer.saveGroup(group);
    await writer.flush();

    const reader = new TursoPersistence(url);
    const loaded = await reader.load();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toEqual(group);
  });

  it('upserts updates and prunes deleted expenses on re-save', async () => {
    const writer = new TursoPersistence(url);
    const updated = sampleGroup();
    updated.members[1].active = true;
    updated.expenses = updated.expenses.filter((e) => e.id !== 'e_2');
    updated.expenses[0] = { ...updated.expenses[0], description: 'Cena aggiornata', category: 'altro' };
    await writer.saveGroup(updated);
    await writer.flush();

    const loaded = await new TursoPersistence(url).load();
    expect(loaded[0].members.find((m) => m.id === 'm_b')?.active).toBe(true);
    expect(loaded[0].expenses).toHaveLength(1);
    expect(loaded[0].expenses[0].description).toBe('Cena aggiornata');
    expect(loaded[0].expenses[0].category).toBe('altro');
  });

  it('Store backed by TursoPersistence survives a restart', async () => {
    const store = new Store({ persistence: new TursoPersistence(url) });
    await store.init();
    const { group, member } = store.createGroup({ name: 'Casa', creatorName: 'Luca' });
    store.addMember(group.id, { name: 'Sara' });
    store.createExpense(group.id, {
      description: 'Affitto',
      amountCents: 90000,
      payerId: member.id,
      date: '2026-02-01',
      category: 'bollette',
      splitMode: 'equal',
      shares: { [member.id]: 1 },
    });
    await store.flush();

    const restarted = new Store({ persistence: new TursoPersistence(url) });
    await restarted.init();
    const reloaded = restarted.getGroupById(group.id);
    expect(reloaded.name).toBe('Casa');
    expect(reloaded.members).toHaveLength(2);
    expect(reloaded.expenses).toHaveLength(1);
    expect(reloaded.expenses[0].category).toBe('bollette');
    expect(reloaded.expenses[0].createdBy).toBe(member.id);
    expect(restarted.getGroupByCode(reloaded.joinCode).id).toBe(group.id);
  });
});
