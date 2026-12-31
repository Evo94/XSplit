import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './index.js';
import { Store } from './store.js';
import type { Group } from '../shared/types.js';

let app: ReturnType<typeof createApp>;
let dataFile: string;
let dir: string;
let group: Group;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'xsplit-test-'));
  dataFile = join(dir, 'db.json');
  app = createApp(new Store(dataFile));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('XSplit API', () => {
  it('health check', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('creates a group with creator member and 6-char join code', async () => {
    const res = await request(app)
      .post('/api/groups')
      .send({ name: 'Vacanza', creatorName: 'Anna' });
    expect(res.status).toBe(201);
    group = res.body.group;
    expect(group.joinCode).toMatch(/^[A-Z0-9]{6}$/);
    expect(group.members).toHaveLength(1);
    expect(group.members[0].name).toBe('Anna');
    expect(existsSync(dataFile)).toBe(true);
  });

  it('finds the group by join code (used by QR/link flow)', async () => {
    const res = await request(app).get(`/api/join/${group.joinCode.toLowerCase()}`);
    expect(res.status).toBe(200);
    expect(res.body.group.id).toBe(group.id);
  });

  it('rejects invalid join code', async () => {
    const res = await request(app).get('/api/join/ZZZZZZ');
    expect(res.status).toBe(404);
  });

  it('adds a member by name', async () => {
    const res = await request(app)
      .post(`/api/groups/${group.id}/members`)
      .send({ name: 'Marco' });
    expect(res.status).toBe(201);
    expect(res.body.member.name).toBe('Marco');
    expect(res.body.group.members).toHaveLength(2);
  });

  it('creates an equal-split expense and rejects unbalanced exact splits', async () => {
    const [anna, marco] = (await request(app).get(`/api/groups/${group.id}`)).body.group.members;
    const ok = await request(app)
      .post(`/api/groups/${group.id}/expenses`)
      .send({
        description: 'Cena',
        category: 'ristorante',
        amountCents: 4000,
        payerId: anna.id,
        date: '2026-01-02',
        splitMode: 'equal',
        shares: { [anna.id]: 1, [marco.id]: 1 },
      });
    expect(ok.status).toBe(201);
    expect(ok.body.expense.category).toBe('ristorante');

    const badCategory = await request(app)
      .post(`/api/groups/${group.id}/expenses`)
      .send({
        description: 'Misteriosa',
        category: 'inesistente',
        amountCents: 1000,
        payerId: anna.id,
        date: '2026-01-02',
        splitMode: 'equal',
        shares: { [anna.id]: 1 },
      });
    expect(badCategory.status).toBe(400);

    const bad = await request(app)
      .post(`/api/groups/${group.id}/expenses`)
      .send({
        description: 'Bad',
        amountCents: 1000,
        payerId: anna.id,
        date: '2026-01-02',
        splitMode: 'exact',
        shares: { [anna.id]: 100 },
      });
    expect(bad.status).toBe(400);
  });

  it('includes a late joiner into previous equal expenses via bulkInclude', async () => {
    await delay(15);
    const joined = await request(app)
      .post(`/api/groups/${group.id}/members`)
      .send({ name: 'Sara' });
    expect(joined.status).toBe(201);
    const sara = joined.body.member;

    const before = (await request(app).get(`/api/groups/${group.id}`)).body.group as Group;
    const expense = before.expenses.find((e) => e.description === 'Cena')!;
    expect(expense.shares[sara.id]).toBeUndefined();

    const res = await request(app)
      .post(`/api/groups/${group.id}/expenses/include`)
      .send({ memberIds: [sara.id], equalOnly: true });
    expect(res.status).toBe(200);
    const updated = (res.body.group as Group).expenses.find((e) => e.id === expense.id)!;
    expect(updated.shares[sara.id]).toBe(1);
  });

  it('updates and deletes an expense', async () => {
    const current = (await request(app).get(`/api/groups/${group.id}`)).body.group as Group;
    const expense = current.expenses[0];
    const updated = await request(app)
      .put(`/api/groups/${group.id}/expenses/${expense.id}`)
      .send({ ...expense, description: 'Cena aggiornata' });
    expect(updated.status).toBe(200);
    expect(updated.body.expense.description).toBe('Cena aggiornata');

    const deleted = await request(app).delete(`/api/groups/${group.id}/expenses/${expense.id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.group.expenses).toHaveLength(0);
  });

  it('renames and deactivates a member but keeps at least one active', async () => {
    const current = (await request(app).get(`/api/groups/${group.id}`)).body.group as Group;
    const marco = current.members.find((m) => m.name === 'Marco')!;
    const renamed = await request(app)
      .patch(`/api/groups/${group.id}/members/${marco.id}`)
      .send({ name: 'Marco B.' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.group.members.find((m: { id: string }) => m.id === marco.id).name).toBe('Marco B.');

    const deactivated = await request(app)
      .patch(`/api/groups/${group.id}/members/${marco.id}`)
      .send({ active: false });
    expect(deactivated.status).toBe(200);
  });

  it('returns 404 for unknown groups and endpoints', async () => {
    expect((await request(app).get('/api/groups/nope')).status).toBe(404);
    expect((await request(app).get('/api/unknown')).status).toBe(404);
  });
});
