import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, Store } from './store.js';
import { formatMoney } from '../shared/money.js';
import { createPushServiceFromEnv, type PushService } from './push.js';
import { TursoPersistence } from './turso.js';

export function createApp(store: Store, push?: PushService): Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const wrap = (fn: (req: Request, res: Response) => unknown) =>
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = fn(req, res);
        if (result instanceof Promise) result.catch(next);
      } catch (err) {
        next(err);
      }
    };

  const param = (req: Request, name: string): string => {
    const value = req.params[name];
    return Array.isArray(value) ? value[0] : value;
  };

  const notifyMember = (groupId: string, memberId: string, title: string, body: string) => {
    if (!push) return;
    void push.notifyMember(groupId, memberId, title, body, `/groups/${groupId}`).catch((err) => {
      console.error('[xsplit] Errore notifica push mirata:', err);
    });
  };

  const notifyGroup = (groupId: string, excludeMemberId: string | null, title: string, body: string) => {
    if (!push) return;
    void push.notify(groupId, excludeMemberId, title, body, `/groups/${groupId}`).catch((err) => {
      console.error('[xsplit] Errore notifica push:', err);
    });
  };

  app.get('/api/health', (_req, res) => res.json({ ok: true }));

  app.get('/api/groups', wrap((req, res) => {
    res.json({ groups: store.listGroups(typeof req.query.memberId === 'string' ? req.query.memberId : undefined) });
  }));

  app.post('/api/groups', wrap((req, res) => {
    const { group, member } = store.createGroup(req.body ?? {}, req.body?.currency);
    res.status(201).json({ group, member });
  }));

  app.get('/api/join/:code', wrap((req, res) => {
    res.json({ group: store.getGroupByCode(param(req, 'code')) });
  }));

  app.get('/api/groups/:groupId/events', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    // Validate group exists before opening a stream
    store.getGroupById(groupId);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    res.write(`event: group\ndata: ${JSON.stringify(store.getGroupById(groupId))}\n\n`);

    const listener = (group: unknown) => {
      res.write(`event: group\ndata: ${JSON.stringify(group)}\n\n`);
    };
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
    store.on(`group:${groupId}`, listener);
    req.on('close', () => {
      clearInterval(heartbeat);
      store.off(`group:${groupId}`, listener);
    });
  }));

  app.get('/api/groups/:groupId', wrap((req, res) => {
    res.json({ group: store.getGroupById(param(req, 'groupId')) });
  }));

  app.post('/api/groups/:groupId/members', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const result = store.addMember(groupId, req.body ?? {});
    notifyGroup(groupId, result.member.id, 'Nuovo membro', `${result.member.name} si è unito al gruppo «${result.group.name}»`);
    res.status(201).json(result);
  }));

  app.patch('/api/groups/:groupId/members/:memberId', wrap((req, res) => {
    res.json({ group: store.updateMember(param(req, 'groupId'), param(req, 'memberId'), req.body ?? {}) });
  }));

  app.post('/api/groups/:groupId/expenses', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const result = store.createExpense(groupId, req.body ?? {});
    const payer = result.group.members.find((m) => m.id === result.expense.payerId);
    notifyGroup(
      groupId,
      result.expense.payerId,
      'Nuova spesa',
      `${payer?.name ?? 'Qualcuno'} ha aggiunto «${result.expense.description}» (${formatMoney(result.expense.amountCents, result.group.currency)})`,
    );
    res.status(201).json(result);
  }));

  app.put('/api/groups/:groupId/expenses/:expenseId', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const result = store.updateExpense(groupId, param(req, 'expenseId'), req.body ?? {});
    const payer = result.group.members.find((m) => m.id === result.expense.payerId);
    if (result.applied) {
      notifyGroup(
        groupId,
        result.expense.payerId,
        'Spesa aggiornata',
        `${payer?.name ?? 'Qualcuno'} ha modificato «${result.expense.description}» (${formatMoney(result.expense.amountCents, result.group.currency)})`,
      );
    } else if (result.expense.pendingEdit) {
      const proposer = result.group.members.find((m) => m.id === result.expense.pendingEdit?.proposedBy);
      notifyMember(
        groupId,
        result.expense.createdBy,
        'Modifica proposta',
        `${proposer?.name ?? 'Qualcuno'} ha proposto una modifica a «${result.expense.description}»: conferma tu se applicarla`,
      );
    }
    res.json(result);
  }));

  app.post('/api/groups/:groupId/expenses/:expenseId/confirm-edit', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const actorMemberId = (req.body ?? {}).actorMemberId as string | undefined;
    const result = store.confirmExpenseEdit(groupId, param(req, 'expenseId'), actorMemberId);
    notifyGroup(
      groupId,
      result.expense.payerId,
      'Spesa aggiornata',
      `La modifica a «${result.expense.description}» è stata confermata e applicata`,
    );
    res.json(result);
  }));

  app.post('/api/groups/:groupId/expenses/:expenseId/reject-edit', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const actorMemberId = (req.body ?? {}).actorMemberId as string | undefined;
    const before = store.getGroupById(groupId).expenses.find((e) => e.id === param(req, 'expenseId'));
    const result = store.rejectExpenseEdit(groupId, param(req, 'expenseId'), actorMemberId);
    if (before?.pendingEdit) {
      notifyMember(
        groupId,
        before.pendingEdit.proposedBy,
        'Modifica rifiutata',
        `La tua modifica a «${result.expense.description}» non è stata approvata`,
      );
    }
    res.json(result);
  }));

  app.post('/api/groups/:groupId/expenses/:expenseId/cancel-proposal', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const actorMemberId = (req.body ?? {}).actorMemberId as string | undefined;
    res.json(store.cancelExpenseProposal(groupId, param(req, 'expenseId'), actorMemberId));
  }));

  app.delete('/api/groups/:groupId/expenses/:expenseId', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const expenseId = param(req, 'expenseId');
    const before = store.getGroupById(groupId).expenses.find((e) => e.id === expenseId);
    const actor = typeof req.query.actorMemberId === 'string' ? req.query.actorMemberId : undefined;
    const result = store.deleteExpense(groupId, expenseId, actor);
    if (before) {
      const payer = result.members.find((m) => m.id === before.payerId);
      notifyGroup(
        groupId,
        before.payerId,
        'Spesa eliminata',
        `${payer?.name ?? 'Qualcuno'} ha eliminato «${before.description}»`,
      );
    }
    res.json({ group: result });
  }));

  app.post('/api/groups/:groupId/expenses/include', wrap((req, res) => {
    const groupId = param(req, 'groupId');
    const actorMemberId = (req.body ?? {}).actorMemberId as string | undefined;
    const group = store.bulkInclude(groupId, req.body ?? {});
    if (actorMemberId) {
      const notified = new Set<string>();
      for (const e of group.expenses) {
        if (e.pendingEdit?.proposedBy === actorMemberId && !notified.has(e.createdBy)) {
          notified.add(e.createdBy);
          notifyMember(
            groupId,
            e.createdBy,
            'Modifica proposta',
            `Ti è stata proposta l'inclusione di nuovi membri in una tua spesa («${e.description}»)`,
          );
        }
      }
    }
    res.json({ group });
  }));

  app.get('/api/push/pubkey', (_req, res) => {
    res.json({ publicKey: push?.publicKey() ?? null });
  });

  app.post('/api/push/subscribe', wrap(async (req, res) => {
    if (!push) return res.status(503).json({ error: 'Notifiche push non configurate sul server.' });
    const body = (req.body ?? {}) as {
      groupId?: string;
      memberId?: string;
      subscription?: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    };
    const endpoint = body.subscription?.endpoint;
    const p256dh = body.subscription?.keys?.p256dh;
    const auth = body.subscription?.keys?.auth;
    if (!body.groupId || !endpoint || !p256dh || !auth) {
      return res.status(400).json({ error: 'Sottoscrizione push non valida.' });
    }
    store.getGroupById(body.groupId); // 404 se il gruppo non esiste
    await push.subscribe({
      endpoint,
      groupId: body.groupId,
      memberId: body.memberId ?? null,
      keys: { p256dh, auth },
    });
    res.status(201).json({ ok: true });
  }));

  app.post('/api/push/unsubscribe', wrap(async (req, res) => {
    if (!push) return res.status(503).json({ error: 'Notifiche push non configurate sul server.' });
    const body = (req.body ?? {}) as { endpoint?: string; groupId?: string };
    if (!body.endpoint) return res.status(400).json({ error: 'Endpoint mancante.' });
    await push.unsubscribe(body.endpoint, body.groupId);
    res.json({ ok: true });
  }));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint non trovato.' }));

  // Serve built web / PWA assets and SPA routes (including /g/:code)
  const here = dirname(fileURLToPath(import.meta.url));
  const webCandidates = [
    process.env.XSPLIT_WEB_DIR,
    join(here, '..', 'dist'),
    join(here, '..', '..', 'dist'),
    join(process.cwd(), 'dist'),
  ].filter((c): c is string => Boolean(c));
  const webDir = resolve(webCandidates.find((c) => existsSync(c)) ?? webCandidates[webCandidates.length - 1]);
  if (existsSync(webDir)) {
    app.use(express.static(webDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(join(webDir, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Richiesta JSON non valida.' });
      return;
    }
    console.error(err);
    res.status(500).json({ error: 'Errore interno del server.' });
  });

  return app;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const persistence = TursoPersistence.fromEnv();
  const store = new Store(persistence ? { persistence } : undefined);
  const port = Number(process.env.PORT ?? 3001);

  const shutdown = async (signal: string) => {
    console.log(`[xsplit] ${signal} ricevuto, chiudo…`);
    try {
      await store.flush();
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  const start = async () => {
    if (persistence) {
      await store.init();
      console.log('[xsplit] Database Turso collegato, sync attiva per gruppi, membri e spese.');
    } else {
      console.log('[xsplit] Database locale JSON (imposta TURSO_DATABASE_URL per la sync online).');
    }
    const push = createPushServiceFromEnv();
    await push.init();
    console.log(
      push.enabled
        ? '[xsplit] Notifiche push attive (VAPID configurate).'
        : '[xsplit] Notifiche push disattivate (imposta VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY per attivarle).',
    );
    const app = createApp(store, push);
    app.listen(port, '0.0.0.0', () => {
      console.log(`XSplit server pronto su http://0.0.0.0:${port}`);
    });
  };
  void start();
}
