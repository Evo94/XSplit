import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, Store } from './store.js';
import { TursoPersistence } from './turso.js';

export function createApp(store: Store): Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const wrap = (fn: (req: Request, res: Response) => void | Promise<void>) =>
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
    res.status(201).json(store.addMember(param(req, 'groupId'), req.body ?? {}));
  }));

  app.patch('/api/groups/:groupId/members/:memberId', wrap((req, res) => {
    res.json({ group: store.updateMember(param(req, 'groupId'), param(req, 'memberId'), req.body ?? {}) });
  }));

  app.post('/api/groups/:groupId/expenses', wrap((req, res) => {
    res.status(201).json(store.createExpense(param(req, 'groupId'), req.body ?? {}));
  }));

  app.put('/api/groups/:groupId/expenses/:expenseId', wrap((req, res) => {
    res.json(store.updateExpense(param(req, 'groupId'), param(req, 'expenseId'), req.body ?? {}));
  }));

  app.delete('/api/groups/:groupId/expenses/:expenseId', wrap((req, res) => {
    res.json({ group: store.deleteExpense(param(req, 'groupId'), param(req, 'expenseId')) });
  }));

  app.post('/api/groups/:groupId/expenses/include', wrap((req, res) => {
    res.json({ group: store.bulkInclude(param(req, 'groupId'), req.body ?? {}) });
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
    const app = createApp(store);
    app.listen(port, '0.0.0.0', () => {
      console.log(`XSplit server pronto su http://0.0.0.0:${port}`);
    });
  };
  void start();
}
