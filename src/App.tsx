import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BellOff,
  ChevronLeft,
  Clock,
  History,
  Pencil,
  Plus,
  QrCode,
  Receipt,
  Scale,
  ScanLine,
  Server,
  Split,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getServerUrl,
  initProvider,
  isNative,
  switchProvider,
  type DataProvider,
} from './api.js';
import { extractCode, getMemberId, getSavedName, setMemberId, setSavedName } from './identity.js';
import { isPushEnabledFor, pushSupported, subscribeToGroupPush, unsubscribeFromGroupPush } from './push.js';
import {
  computeShares,
  creatorOf,
  formatDate,
  formatMoney,
  formatShortDate,
  getBalances,
  getExpensesMissingLateJoiners,
  getLateJoiners,
  initials,
  simplifyDebts,
} from '../shared/money.js';
import { categoryDef } from '../shared/categories.js';
import type { CreateExpenseInput, Expense, ExpenseCategory, Group, GroupSummary, Member, SplitMode } from '../shared/types.js';
import { CATEGORY_ICONS, CategoryBadge, CategoryIconBox } from './components/categoryIcons.tsx';
import { ExpenseForm } from './components/ExpenseForm.tsx';
import { InviteSheet } from './components/InviteSheet.tsx';
import { QrScanner } from './components/QrScanner.tsx';
import { Avatar, AvatarStack, ConfirmModal, Sheet, Toast } from './components/ui.tsx';

type View = { name: 'home' } | { name: 'join'; code: string } | { name: 'group'; id: string };
type Tab = 'expenses' | 'balances' | 'members';

const MODE_LABELS: Record<SplitMode, string> = {
  equal: 'Equa',
  exact: 'Importi',
  percent: 'Percentuale',
  shares: 'Quote',
  consumption: 'A consumo',
};

function memberById(group: Group, id: string): Member | undefined {
  return group.members.find((m) => m.id === id);
}

function parseRoute(): View {
  const path = window.location.pathname;
  const joinMatch = path.match(/^\/g\/([A-Za-z0-9]{6})\/?$/);
  if (joinMatch) return { name: 'join', code: joinMatch[1].toUpperCase() };
  const groupMatch = path.match(/^\/groups\/([^/]+)\/?$/);
  if (groupMatch) return { name: 'group', id: decodeURIComponent(groupMatch[1]) };
  return { name: 'home' };
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
}

export default function App() {
  const [provider, setProvider] = useState<DataProvider | null>(null);
  const [providerReady, setProviderReady] = useState(false);
  const [view, setView] = useState<View>(() => parseRoute());
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number>(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const navigate = useCallback((next: View) => {
    const path =
      next.name === 'home' ? '/' : next.name === 'join' ? `/g/${next.code}` : `/groups/${next.id}`;
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    setView(next);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onPop = () => setView(parseRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    let alive = true;
    initProvider()
      .then(({ provider: p }) => {
        if (alive) {
          setProvider(p);
          setProviderReady(true);
        }
      })
      .catch(() => {
        if (alive) setProviderReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const handleProviderSwitch = useCallback(
    async (url: string | null) => {
      const p = await switchProvider(url);
      setProvider(p);
      setProviderReady(true);
      return p;
    },
    [],
  );

  if (!providerReady || !provider) {
    return (
      <div className="app-column">
        <div className="loading-screen">Avvio di XSplit…</div>
      </div>
    );
  }

  return (
    <div className="app-column">
      {view.name === 'home' && (
        <HomeScreen
          provider={provider}
          onOpenGroup={(id) => navigate({ name: 'group', id })}
          onOpenJoin={(code) => navigate({ name: 'join', code })}
          onToast={showToast}
          onProviderSwitch={handleProviderSwitch}
        />
      )}
      {view.name === 'join' && (
        <JoinScreen
          provider={provider}
          code={view.code}
          onJoined={(groupId) => navigate({ name: 'group', id: groupId })}
          onBack={() => navigate({ name: 'home' })}
          onToast={showToast}
        />
      )}
      {view.name === 'group' && (
        <GroupScreen
          provider={provider}
          groupId={view.id}
          onBack={() => navigate({ name: 'home' })}
          onToast={showToast}
        />
      )}
      {toast && <Toast message={toast} />}
    </div>
  );
}

/* ============================== HOME ============================== */

function HomeScreen({
  provider,
  onOpenGroup,
  onOpenJoin,
  onToast,
  onProviderSwitch,
}: {
  provider: DataProvider;
  onOpenGroup: (id: string) => void;
  onOpenJoin: (code: string) => void;
  onToast: (msg: string) => void;
  onProviderSwitch: (url: string | null) => Promise<DataProvider>;
}) {
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [groupName, setGroupName] = useState('');
  const [yourName, setYourName] = useState(getSavedName());
  const [creating, setCreating] = useState(false);
  const [joinInput, setJoinInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await provider.listGroups();
      setGroups(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Impossibile caricare i gruppi.');
    } finally {
      setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const createGroup = async () => {
    setJoinError(null);
    if (!groupName.trim()) {
      setJoinError('Inserisci un nome per il gruppo.');
      return;
    }
    if (!yourName.trim()) {
      setJoinError('Inserisci il tuo nome.');
      return;
    }
    setCreating(true);
    try {
      const { group, member } = await provider.createGroup({
        name: groupName.trim(),
        creatorName: yourName.trim(),
      });
      setMemberId(group.id, member.id);
      setSavedName(yourName.trim());
      onToast('Gruppo creato! Condividi il codice per invitare gli altri.');
      onOpenGroup(group.id);
    } catch (e) {
      setJoinError(e instanceof Error ? e.message : 'Errore durante la creazione del gruppo.');
    } finally {
      setCreating(false);
    }
  };

  const submitJoin = (raw: string) => {
    const code = extractCode(raw);
    if (!code) {
      setJoinError('Codice non valido: inserisci il codice a 6 caratteri oppure incolla il link di invito.');
      return;
    }
    onOpenJoin(code);
  };

  return (
    <>
      <header className="topbar">
        <div className="logo-badge">
          <Split />
        </div>
        <h1>XSplit</h1>
        <button type="button" className="icon-btn" onClick={() => setServerOpen(true)} aria-label="Impostazioni server">
          <Server />
        </button>
      </header>

      <main className="content no-fab">
        <div className="hero">
          <h2>Dividi le spese, senza pensieri</h2>
          <p>Crea un gruppo, invita gli amici con link, QR o codice e registra ogni spesa: equa o personalizzata, anche per chi arriva dopo.</p>
        </div>

        {provider.mode === 'local' && (
          <div className="info-banner">
            <Server />
            <span>
              <strong>Modalità locale:</strong> i gruppi restano su questo dispositivo. Per condividere con altri telefoni, imposta
              l'indirizzo del server XSplit.
              <button type="button" className="btn btn-amber btn-sm" style={{ marginTop: 8 }} onClick={() => setServerOpen(true)}>
                Imposta server
              </button>
            </span>
          </div>
        )}

        <section className="card" aria-label="Crea gruppo">
          <h3>Crea un nuovo gruppo</h3>
          <p className="hint">Per un viaggio, una casa in affitto, una cena…</p>
          <div className="field">
            <label htmlFor="home-group-name">Nome del gruppo</label>
            <input
              id="home-group-name"
              className="input"
              placeholder="Es. Vacanza in Toscana"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="home-your-name">Il tuo nome</label>
            <input
              id="home-your-name"
              className="input"
              placeholder="Es. Giulia"
              value={yourName}
              onChange={(e) => setYourName(e.target.value)}
            />
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={() => void createGroup()} disabled={creating}>
            <Plus /> {creating ? 'Creazione…' : 'Crea gruppo'}
          </button>
        </section>

        <section className="card" aria-label="Entra in un gruppo">
          <h3>Entra in un gruppo</h3>
          <p className="hint">Usa il codice a 6 caratteri, incolla il link ricevuto o scansiona il QR.</p>
          {joinError && (
            <div className="error-banner">
              <AlertTriangle /> <span>{joinError}</span>
            </div>
          )}
          <div className="field">
            <label htmlFor="home-join-code">Codice o link di invito</label>
            <input
              id="home-join-code"
              className="input"
              placeholder="Es. K7P2QX oppure https://…/g/K7P2QX"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitJoin(joinInput);
              }}
              autoCapitalize="characters"
            />
          </div>
          <div className="flex-gap">
            <button type="button" className="btn btn-teal" onClick={() => submitJoin(joinInput)}>
              <ArrowRight /> Entra
            </button>
            <button type="button" className="btn btn-sky" onClick={() => setScannerOpen(true)}>
              <ScanLine /> Scansiona QR
            </button>
          </div>
        </section>

        <h2 className="section-title">I miei gruppi</h2>
        {loading && <div className="empty">Caricamento gruppi…</div>}
        {error && (
          <div className="card">
            <div className="error-banner" style={{ marginBottom: 8 }}>
              <AlertTriangle /> <span>{error}</span>
            </div>
            <button type="button" className="btn btn-block" onClick={() => setReloadKey((k) => k + 1)}>
              Riprova
            </button>
          </div>
        )}
        {!loading && !error && groups.length === 0 && (
          <div className="empty">
            <Users />
            <div>
              Non hai ancora gruppi.
              <br />
              Creane uno qui sopra o entra con un codice di invito.
            </div>
          </div>
        )}
        {!loading &&
          groups.map((g) => (
            <button key={g.id} type="button" className="group-card" onClick={() => onOpenGroup(g.id)}>
              <div className="group-badge" style={{ background: 'linear-gradient(135deg,#4f46e5,#7c3aed)' }}>
                {initials(g.name)}
              </div>
              <div className="group-meta">
                <div className="name">{g.name}</div>
                <div className="sub">
                  {g.memberCount} {g.memberCount === 1 ? 'membro' : 'membri'} · {g.expenseCount}{' '}
                  {g.expenseCount === 1 ? 'spesa' : 'spese'}
                </div>
              </div>
              <div className="balance-chip zero">
                <span className="lbl">Totale</span>
                {formatMoney(g.totalCents, g.currency)}
              </div>
            </button>
          ))}
      </main>

      {scannerOpen && (
        <QrScanner
          onResult={(text) => {
            setScannerOpen(false);
            const code = extractCode(text);
            if (code) onOpenJoin(code);
            else {
              setJoinError('QR code non valido per XSplit.');
            }
          }}
          onClose={() => setScannerOpen(false)}
        />
      )}

      {serverOpen && (
        <ServerSettingsSheet
          provider={provider}
          onClose={() => setServerOpen(false)}
          onToast={onToast}
          onSwitched={async (url) => {
            await onProviderSwitch(url);
            setServerOpen(false);
            setReloadKey((k) => k + 1);
          }}
        />
      )}
    </>
  );
}

function ServerSettingsSheet({
  provider,
  onClose,
  onToast,
  onSwitched,
}: {
  provider: DataProvider;
  onClose: () => void;
  onToast: (msg: string) => void;
  onSwitched: (url: string | null) => void | Promise<void>;
}) {
  const [url, setUrl] = useState(getServerUrl() ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const connect = async (value: string | null) => {
    setBusy(true);
    setErr(null);
    try {
      const clean = value?.trim().replace(/\/$/, '') || null;
      if (clean) {
        const parsed = new URL(clean.startsWith('http') ? clean : `http://${clean}`);
        await onSwitched(parsed.origin);
        onToast(provider.mode === 'local' ? 'Modalità locale attiva' : 'Server collegato');
      } else {
        await onSwitched(null);
        onToast('Modalità locale attiva');
      }
    } catch {
      setErr('Indirizzo del server non valido. Esempio: http://192.168.1.50:3001');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Server XSplit" onClose={onClose}>
      <p className="hint" style={{ marginTop: 0 }}>
        Stato attuale: <strong>{provider.mode === 'remote' ? 'collegato a un server' : 'modalità locale (solo questo dispositivo)'}</strong>.
        {isNative() &&
          ' Nell’app Android imposta qui l’indirizzo del server per condividere i gruppi con gli altri telefoni.'}
      </p>
      {err && (
        <div className="error-banner">
          <AlertTriangle /> <span>{err}</span>
        </div>
      )}
      <div className="field">
        <label htmlFor="server-url">Indirizzo del server</label>
        <input
          id="server-url"
          className="input"
          placeholder="http://192.168.1.50:3001"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </div>
      <div className="sheet-actions" style={{ marginTop: 0 }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void connect(null)}>
          Modalità locale
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void connect(url)}>
          {busy ? 'Connessione…' : 'Connetti'}
        </button>
      </div>
      <p className="small-note" style={{ marginTop: 12 }}>
        Avvia il server con <code>npm run build:server && npm start</code> e usa l'indirizzo IP del PC dal telefono (stessa rete Wi-Fi).
      </p>
    </Sheet>
  );
}

/* ============================== JOIN ============================== */

function JoinScreen({
  provider,
  code,
  onJoined,
  onBack,
  onToast,
}: {
  provider: DataProvider;
  code: string;
  onJoined: (groupId: string) => void;
  onBack: () => void;
  onToast: (msg: string) => void;
}) {
  const [group, setGroup] = useState<Group | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(getSavedName());
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    let alive = true;
    provider
      .getGroupByCode(code)
      .then((g) => {
        if (!alive) return;
        const existingId = getMemberId(g.id);
        if (existingId && g.members.some((m) => m.id === existingId && m.active)) {
          onJoined(g.id);
          return;
        }
        setGroup(g);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : 'Gruppo non trovato con questo codice.');
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, code]);

  const join = async () => {
    if (!group) return;
    if (!name.trim()) {
      setError('Inserisci il tuo nome per entrare nel gruppo.');
      return;
    }
    setError(null);
    setJoining(true);
    try {
      const { member } = await provider.addMember(group.id, { name: name.trim() });
      setMemberId(group.id, member.id);
      setSavedName(name.trim());
      onToast(`Benvenuto nel gruppo «${group.name}»!`);
      onJoined(group.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Errore durante l’ingresso nel gruppo.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Indietro">
          <ChevronLeft />
        </button>
        <h1>Entra nel gruppo</h1>
      </header>
      <main className="content no-fab">
        {error && !group && (
          <div className="card">
            <div className="error-banner">
              <AlertTriangle /> <span>{error}</span>
            </div>
            <button type="button" className="btn btn-block" onClick={onBack}>
              Torna alla home
            </button>
          </div>
        )}
        {!group && !error && <div className="empty">Caricamento gruppo…</div>}
        {group && (
          <section className="card">
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
              <div className="group-badge" style={{ background: 'linear-gradient(135deg,#4f46e5,#7c3aed)' }}>
                {initials(group.name)}
              </div>
              <div>
                <h3 style={{ margin: 0 }}>{group.name}</h3>
                <p className="hint mb0">
                  {group.members.filter((m) => m.active).length} membri · {group.expenses.length} spese
                </p>
              </div>
            </div>
            {error && (
              <div className="error-banner">
                <AlertTriangle /> <span>{error}</span>
              </div>
            )}
            <div className="field">
              <label htmlFor="join-name">Come ti chiami nel gruppo?</label>
              <input
                id="join-name"
                className="input"
                placeholder="Es. Marco"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void join();
                }}
              />
            </div>
            <button type="button" className="btn btn-primary btn-block" disabled={joining} onClick={() => void join()}>
              <UserPlus /> {joining ? 'Ingresso…' : 'Entra nel gruppo'}
            </button>
            <p className="small-note center" style={{ marginTop: 10 }}>
              Codice gruppo: <strong>{group.joinCode}</strong>
            </p>
          </section>
        )}
      </main>
    </>
  );
}

/* ============================== GROUP ============================== */

function GroupScreen({
  provider,
  groupId,
  onBack,
  onToast,
}: {
  provider: DataProvider;
  groupId: string;
  onBack: () => void;
  onToast: (msg: string) => void;
}) {
  const [group, setGroup] = useState<Group | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('expenses');
  const [myMemberId, setMyMemberId] = useState<string | null>(() => getMemberId(groupId));
  const [inviteOpen, setInviteOpen] = useState(false);
  const [expenseForm, setExpenseForm] = useState<{ expense?: Expense } | null>(null);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [lateOpen, setLateOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [pushEnabled, setPushEnabled] = useState<boolean>(() => isPushEnabledFor(groupId));
  const [pushBusy, setPushBusy] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Member | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<ExpenseCategory | 'all'>('all');

  useEffect(() => {
    let alive = true;
    provider
      .getGroup(groupId)
      .then((g) => {
        if (!alive) return;
        setGroup(g);
        const stored = getMemberId(groupId);
        if (!stored || !g.members.some((m) => m.id === stored)) setIdentityOpen(true);
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : 'Impossibile caricare il gruppo.');
      });
    const unsubscribe = provider.subscribe(groupId, (updated) => {
      if (alive) setGroup(updated);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [provider, groupId]);

  const balances = useMemo(() => (group ? getBalances(group) : {}), [group]);
  const debts = useMemo(() => simplifyDebts(balances), [balances]);
  const myMember = group && myMemberId ? memberById(group, myMemberId) : undefined;
  const myBalance = myMemberId ? (balances[myMemberId] ?? 0) : 0;

  const missingExpenses = useMemo(() => (group ? getExpensesMissingLateJoiners(group) : []), [group]);
  const lateMemberIds = useMemo(() => {
    if (!group) return [] as string[];
    const set = new Set<string>();
    for (const e of missingExpenses) for (const m of getLateJoiners(group, e)) set.add(m.id);
    return [...set];
  }, [group, missingExpenses]);

  const sortedExpenses = useMemo(() => {
    if (!group) return [] as Expense[];
    return [...group.expenses].sort((a, b) => {
      const byDate = b.date.localeCompare(a.date);
      if (byDate !== 0) return byDate;
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [group]);

  const categoryTotals = useMemo(() => {
    const totals = new Map<ExpenseCategory, number>();
    for (const e of group?.expenses ?? []) {
      const cat = categoryDef(e.category).id;
      totals.set(cat, (totals.get(cat) ?? 0) + e.amountCents);
    }
    return [...totals.entries()]
      .map(([id, cents]) => ({ def: categoryDef(id), cents }))
      .sort((a, b) => b.cents - a.cents);
  }, [group]);

  const filteredExpenses = useMemo(
    () =>
      categoryFilter === 'all'
        ? sortedExpenses
        : sortedExpenses.filter((e) => categoryDef(e.category).id === categoryFilter),
    [sortedExpenses, categoryFilter],
  );

  const applyGroup = useCallback((g: Group) => setGroup(g), []);

  const handleCreateExpense = async (input: CreateExpenseInput) => {
    const { group: updated } = await provider.createExpense(groupId, input);
    applyGroup(updated);
    setExpenseForm(null);
    onToast('Spesa aggiunta');
    return { applied: true };
  };

  const handleUpdateExpense = async (expenseId: string, input: CreateExpenseInput) => {
    const result = await provider.updateExpense(groupId, expenseId, input);
    applyGroup(result.group);
    setExpenseForm(null);
    if (result.applied) {
      onToast('Spesa aggiornata');
    } else {
      const creator = group?.members.find((m) => m.id === creatorOf(result.expense));
      onToast(`Modifica proposta: sarà attiva quando ${creator?.name ?? 'il creatore'} la confermerà`);
    }
    return { applied: result.applied };
  };

  const handleConfirmProposal = async (expenseId: string) => {
    if (!myMemberId) throw new Error('Identificati per confermare la modifica.');
    const result = await provider.confirmExpenseEdit(groupId, expenseId, myMemberId);
    applyGroup(result.group);
    setExpenseForm(null);
    onToast('Modifica confermata e applicata');
  };

  const handleRejectProposal = async (expenseId: string) => {
    if (!myMemberId) throw new Error('Identificati per rifiutare la modifica.');
    const result = await provider.rejectExpenseEdit(groupId, expenseId, myMemberId);
    applyGroup(result.group);
    setExpenseForm(null);
    onToast('Modifica rifiutata');
  };

  const handleCancelProposal = async (expenseId: string) => {
    if (!myMemberId) throw new Error('Identificati per annullare la proposta.');
    const result = await provider.cancelExpenseProposal(groupId, expenseId, myMemberId);
    applyGroup(result.group);
    setExpenseForm(null);
    onToast('Proposta annullata');
  };

  const handleDeleteExpense = (expense: Expense) => {
    setConfirm({
      title: 'Elimina spesa',
      message: `Vuoi eliminare "${expense.description}" (${formatMoney(expense.amountCents, group?.currency)})? I saldi verranno ricalcolati.`,
      confirmLabel: 'Elimina',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            const updated = await provider.deleteExpense(groupId, expense.id, myMemberId ?? undefined);
            applyGroup(updated);
            setExpenseForm(null);
            onToast('Spesa eliminata');
          } catch (e) {
            onToast(e instanceof Error ? e.message : 'Errore durante l’eliminazione.');
          }
        })();
      },
    });
  };

  const setIdentity = (memberId: string, memberName?: string) => {
    setMemberId(groupId, memberId);
    setMyMemberId(memberId);
    if (memberName) setSavedName(memberName);
    setIdentityOpen(false);
  };

  const includeLateJoiners = async (expenseIds: string[]) => {
    if (!group || !lateMemberIds.length || !expenseIds.length) return;
    const updated = await provider.bulkInclude(groupId, {
      actorMemberId: myMemberId ?? undefined,
      memberIds: lateMemberIds,
      expenseIds,
      equalOnly: false,
    });
    applyGroup(updated);
  };

  if (error && !group) {
    return (
      <>
        <header className="topbar">
          <button type="button" className="icon-btn" onClick={onBack} aria-label="Indietro">
            <ChevronLeft />
          </button>
          <h1>Gruppo</h1>
        </header>
        <main className="content no-fab">
          <div className="card">
            <div className="error-banner">
              <AlertTriangle /> <span>{error}</span>
            </div>
            <button type="button" className="btn btn-block" onClick={onBack}>
              Torna alla home
            </button>
          </div>
        </main>
      </>
    );
  }

  if (!group) {
    return (
      <div className="loading-screen">Caricamento gruppo…</div>
    );
  }

  const totalCents = group.expenses.reduce((s, e) => s + e.amountCents, 0);

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Indietro">
          <ChevronLeft />
        </button>
        <h1>{group.name}</h1>
        <button type="button" className="icon-btn" onClick={() => setActivityOpen(true)} aria-label="Attività recenti">
          <History />
        </button>
        <button type="button" className="icon-btn" onClick={() => setInviteOpen(true)} aria-label="Invita membri">
          <QrCode />
        </button>
      </header>

      <nav className="tabs" aria-label="Sezioni gruppo">
        <button type="button" className={`tab${tab === 'expenses' ? ' active' : ''}`} onClick={() => setTab('expenses')}>
          <Receipt /> Spese
        </button>
        <button type="button" className={`tab${tab === 'balances' ? ' active' : ''}`} onClick={() => setTab('balances')}>
          <Scale /> Saldi
        </button>
        <button type="button" className={`tab${tab === 'members' ? ' active' : ''}`} onClick={() => setTab('members')}>
          <Users /> Membri
        </button>
      </nav>

      <main className="content">
        {myMember && (
          <div className={`balance-banner ${myBalance > 0 ? 'pos' : myBalance < 0 ? 'neg' : 'zero'}`}>
            <span className="lbl">
              {myBalance > 0
                ? `Gli altri ti devono in totale (tu sei in credito)`
                : myBalance < 0
                  ? 'Devi in totale'
                  : 'Sei in pari con il gruppo'}
            </span>
            <div className="amt">{myBalance === 0 ? formatMoney(0, group.currency) : formatMoney(Math.abs(myBalance), group.currency)}</div>
          </div>
        )}

        {provider.mode === 'remote' && pushSupported() && (
          <div className="person-row" style={{ marginBottom: 14 }}>
            <div className="cat-icon" style={{ background: 'var(--c-pink-soft)', color: 'var(--c-pink-2)' }}>
              {pushEnabled ? <Bell /> : <BellOff />}
            </div>
            <div className="person-main">
              <div className="person-name">Notifiche push</div>
              <div className="person-sub">Avvisami quando qualcuno aggiunge una spesa</div>
            </div>
            {pushEnabled ? (
              <button
                type="button"
                className="btn btn-sm"
                disabled={pushBusy}
                onClick={() => {
                  void (async () => {
                    setPushBusy(true);
                    try {
                      await unsubscribeFromGroupPush(groupId);
                      setPushEnabled(false);
                      onToast('Notifiche disattivate per questo gruppo');
                    } finally {
                      setPushBusy(false);
                    }
                  })();
                }}
              >
                Disattiva
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-pink btn-sm"
                disabled={pushBusy}
                onClick={() => {
                  void (async () => {
                    if (!myMemberId) {
                      setIdentityOpen(true);
                      return;
                    }
                    setPushBusy(true);
                    try {
                      await subscribeToGroupPush(groupId, myMemberId);
                      setPushEnabled(true);
                      onToast('Notifiche attivate per questo gruppo');
                    } catch (e) {
                      onToast(e instanceof Error ? e.message : 'Errore attivazione notifiche.');
                    } finally {
                      setPushBusy(false);
                    }
                  })();
                }}
              >
                <Bell /> {pushBusy ? 'Attivo…' : 'Attiva'}
              </button>
            )}
          </div>
        )}

        {missingExpenses.length > 0 && (
          <div className="late-banner">
            <UserPlus />
            <span>
              <strong>
                {lateMemberIds.length} {lateMemberIds.length === 1 ? 'nuovo membro non è incluso' : 'nuovi membri non sono inclusi'} in{' '}
                {missingExpenses.length} {missingExpenses.length === 1 ? 'spesa' : 'spese'} precedenti.
              </strong>
              <br />
              Includili per dividere anche con loro.
            </span>
            <button type="button" className="btn btn-amber btn-sm" onClick={() => setLateOpen(true)}>
              Includi
            </button>
          </div>
        )}

        {tab === 'expenses' && (
          <>
            <p className="small-note" style={{ margin: '2px 4px 10px' }}>
              Totale gruppo: <strong style={{ color: 'var(--ink)' }}>{formatMoney(totalCents, group.currency)}</strong> ·{' '}
              {group.expenses.length} spese
            </p>
            {sortedExpenses.length === 0 && (
              <div className="empty">
                <Receipt />
                <div>
                  Nessuna spesa ancora.
                  <br />
                  Tocca «Nuova spesa» per aggiungerne una.
                </div>
              </div>
            )}
            {sortedExpenses.length > 0 && categoryTotals.length > 1 && (
              <div className="filter-row" role="tablist" aria-label="Filtra per categoria">
                <button
                  type="button"
                  className={`chip${categoryFilter === 'all' ? ' selected' : ''}`}
                  onClick={() => setCategoryFilter('all')}
                >
                  Tutte
                </button>
                {categoryTotals.map(({ def }) => {
                  const Icon = CATEGORY_ICONS[def.id];
                  const count = sortedExpenses.filter((e) => categoryDef(e.category).id === def.id).length;
                  return (
                    <button
                      key={def.id}
                      type="button"
                      className={`chip${categoryFilter === def.id ? ' selected' : ''}`}
                      style={categoryFilter === def.id ? { background: def.color, borderColor: def.color } : undefined}
                      onClick={() => setCategoryFilter(def.id)}
                    >
                      <Icon /> {def.label} · {count}
                    </button>
                  );
                })}
              </div>
            )}
            {sortedExpenses.length > 0 && filteredExpenses.length === 0 && (
              <div className="empty">Nessuna spesa in questa categoria.</div>
            )}
            {filteredExpenses.map((expense) => {
              const payer = memberById(group, expense.payerId);
              const participants = group.members.filter((m) => m.id in expense.shares);
              const late = getLateJoiners(group, expense);
              const myShare =
                myMemberId && expense.shares[myMemberId] !== undefined
                  ? (computeShares(expense, group)[myMemberId] ?? null)
                  : null;
              return (
                <button
                  key={expense.id}
                  type="button"
                  className="expense-row"
                  onClick={() => setExpenseForm({ expense })}
                >
                  {payer ? <CategoryIconBox category={expense.category} /> : <div className="avatar" style={{ background: '#c7cbe0' }}>?</div>}
                  <div className="expense-main">
                    <div className="expense-desc">{expense.description}</div>
                    <div className="expense-sub">
                      <span>{formatShortDate(expense.date)}</span>
                      <span>· pagata da {payer?.name ?? '?'}</span>
                      <span className="tag">{MODE_LABELS[expense.splitMode]}</span>
                      <CategoryBadge category={expense.category} />
                      {expense.pendingEdit && (
                        <span className="tag warn">
                          <Clock /> Modifica in attesa
                        </span>
                      )}
                      {late.length > 0 && (
                        <span className="tag warn">
                          <UserPlus /> {late.length} nuovi non inclusi
                        </span>
                      )}
                    </div>
                    <div className="expense-sub" style={{ marginTop: 4 }}>
                      <AvatarStack members={participants} />
                      {myShare !== null && <span>la tua parte {formatMoney(myShare, group.currency)}</span>}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flex: 'none' }}>
                    <div className="expense-amt">{formatMoney(expense.amountCents, group.currency)}</div>
                  </div>
                </button>
              );
            })}
          </>
        )}

        {tab === 'balances' && (
          <>
            <h2 className="section-title" style={{ marginTop: 4 }}>Chi deve dare a chi</h2>
            {debts.length > 0 && (
              <p className="small-note" style={{ margin: '-4px 4px 10px' }}>
                ⚡ Algoritmo smart: bastano <strong style={{ color: 'var(--ink)' }}>{debts.length} movimenti</strong> (il minimo
                possibile) per saldare tutto il gruppo.
              </p>
            )}
            {debts.length === 0 && (
              <div className="empty">
                <Wallet />
                <div>
                  {group.expenses.length === 0
                    ? 'Aggiungi una spesa per vedere i saldi del gruppo.'
                    : 'Tutti in pari: nessuno deve niente a nessuno.'}
                </div>
              </div>
            )}
            {debts.map((d, i) => {
              const from = memberById(group, d.from);
              const to = memberById(group, d.to);
              if (!from || !to) return null;
              return (
                <div key={i} className="debt-row">
                  <Avatar member={from} size="sm" />
                  <span>
                    <strong>{from.name}</strong>
                  </span>
                  <span className="arrow">
                    <ArrowRight />
                  </span>
                  <Avatar member={to} size="sm" />
                  <span>
                    <strong>{to.name}</strong>
                  </span>
                  <span className="debt-amt">{formatMoney(d.amountCents, group.currency)}</span>
                </div>
              );
            })}

            {categoryTotals.length > 0 && (
              <>
                <h2 className="section-title">Spese per categoria</h2>
                <div className="card" style={{ paddingBottom: 6 }}>
                  {categoryTotals.map(({ def, cents }) => {
                    const Icon = CATEGORY_ICONS[def.id];
                    const pct = categoryTotals[0] ? Math.round((cents / categoryTotals[0].cents) * 100) : 0;
                    return (
                      <div key={def.id} className="cat-bar-row">
                        <div className="cat-bar-head">
                          <span className="cat-icon" style={{ width: 28, height: 28, borderRadius: 9, background: `${def.color}26`, color: def.color, display: 'grid', placeItems: 'center' }}>
                            <Icon style={{ width: 15, height: 15 }} />
                          </span>
                          <span>{def.label}</span>
                          <span className="cat-bar-amt">{formatMoney(cents, group.currency)}</span>
                        </div>
                        <div className="cat-bar-track">
                          <div className="cat-bar-fill" style={{ width: `${pct}%`, background: def.color }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <h2 className="section-title">Saldo di ogni membro</h2>
            {[...group.members]
              .sort((a, b) => (balances[b.id] ?? 0) - (balances[a.id] ?? 0))
              .map((m) => {
                const bal = balances[m.id] ?? 0;
                return (
                  <div key={m.id} className="person-row" style={m.active ? undefined : { opacity: 0.6 }}>
                    <Avatar member={m} />
                    <div className="person-main">
                      <div className="person-name">
                        {m.name}
                        {myMemberId === m.id && <span className="you">Tu</span>}
                        {!m.active && <span className="tag">inattivo</span>}
                      </div>
                      <div className="person-sub">
                        {bal > 0 ? 'gli devono' : bal < 0 ? 'deve dare' : 'in pari'}
                      </div>
                    </div>
                    <div className={`person-amt ${bal > 0 ? 'pos' : bal < 0 ? 'neg' : 'zero'}`}>
                      {bal === 0 ? formatMoney(0, group.currency) : formatMoney(Math.abs(bal), group.currency)}
                    </div>
                  </div>
                );
              })}
          </>
        )}

        {tab === 'members' && (
          <MembersTab
            group={group}
            balances={balances}
            myMemberId={myMemberId}
            onToast={onToast}
            onRename={(m) => setRenameTarget(m)}
            onSetIdentity={(m) => setIdentity(m.id, m.name)}
            onToggleActive={(m) => {
              const activating = !m.active;
              setConfirm({
                title: activating ? 'Riattiva membro' : 'Disattiva membro',
                message: activating
                  ? `Riattivare ${m.name} nel gruppo? Potrà di nuovo partecipare alle spese.`
                  : `Disattivare ${m.name}? Le spese passate restano, ma non potrà essere aggiunto alle nuove.`,
                confirmLabel: activating ? 'Riattiva' : 'Disattiva',
                danger: !activating,
                onConfirm: () => {
                  void (async () => {
                    try {
                      const updated = await provider.updateMember(groupId, m.id, { active: activating });
                      applyGroup(updated);
                      onToast(activating ? `${m.name} riattivato` : `${m.name} disattivato`);
                    } catch (e) {
                      onToast(e instanceof Error ? e.message : 'Errore.');
                    }
                  })();
                },
              });
            }}
            onIncludeMember={(m) => {
              void (async () => {
                try {
                  const updated = await provider.bulkInclude(groupId, { actorMemberId: myMemberId ?? undefined, memberIds: [m.id], equalOnly: true });
                  applyGroup(updated);
                  onToast(`${m.name} incluso nelle spese equamente divise`);
                } catch (e) {
                  onToast(e instanceof Error ? e.message : 'Errore.');
                }
              })();
            }}
          />
        )}
      </main>

      {tab === 'expenses' && (
        <button type="button" className="fab" onClick={() => setExpenseForm({})}>
          <Plus /> Nuova spesa
        </button>
      )}
      {tab === 'members' && (
        <button type="button" className="fab fab-pink" onClick={() => setInviteOpen(true)}>
          <QrCode /> Invita membri
        </button>
      )}

      {inviteOpen && <InviteSheet group={group} onClose={() => setInviteOpen(false)} onToast={onToast} />}

      {activityOpen && <ActivitySheet group={group} onClose={() => setActivityOpen(false)} />}

      {expenseForm && (
        <ExpenseForm
          group={group}
          expense={expenseForm.expense}
          currentMemberId={myMemberId}
          onSave={(input) =>
            expenseForm.expense ? handleUpdateExpense(expenseForm.expense.id, input) : handleCreateExpense(input)
          }
          onRequestDelete={
            expenseForm.expense ? () => handleDeleteExpense(expenseForm.expense!) : undefined
          }
          onConfirmProposal={
            expenseForm.expense ? () => handleConfirmProposal(expenseForm.expense!.id) : undefined
          }
          onRejectProposal={
            expenseForm.expense ? () => handleRejectProposal(expenseForm.expense!.id) : undefined
          }
          onCancelProposal={
            expenseForm.expense ? () => handleCancelProposal(expenseForm.expense!.id) : undefined
          }
          onClose={() => setExpenseForm(null)}
        />
      )}

      {identityOpen && (
        <IdentitySheet
          group={group}
          onPick={(m) => {
            setIdentity(m.id, m.name);
            onToast(`Ciao, ${m.name}!`);
          }}
          onJoinNew={async (name) => {
            const { member, group: updated } = await provider.addMember(groupId, { name });
            applyGroup(updated);
            setIdentity(member.id, member.name);
            onToast(`Benvenuto nel gruppo, ${member.name}!`);
          }}
          onClose={() => setIdentityOpen(false)}
        />
      )}

      {lateOpen && (
        <LateJoinersSheet
          group={group}
          onConfirm={async (ids) => {
            await includeLateJoiners(ids);
            setLateOpen(false);
            onToast('Nuovi membri inclusi nelle spese selezionate');
          }}
          onClose={() => setLateOpen(false)}
        />
      )}

      {renameTarget && (
        <RenameSheet
          member={renameTarget}
          onClose={() => setRenameTarget(null)}
          onSave={async (name) => {
            const updated = await provider.updateMember(groupId, renameTarget.id, { name });
            applyGroup(updated);
            setRenameTarget(null);
            onToast('Nome aggiornato');
          }}
        />
      )}

      {confirm && (
        <ConfirmModal
          title={confirm.title}
          message={confirm.message}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          onConfirm={() => {
            const fn = confirm.onConfirm;
            setConfirm(null);
            fn();
          }}
          onClose={() => setConfirm(null)}
        />
      )}
    </>
  );
}

function MembersTab({
  group,
  balances,
  myMemberId,
  onToast,
  onRename,
  onSetIdentity,
  onToggleActive,
  onIncludeMember,
}: {
  group: Group;
  balances: Record<string, number>;
  myMemberId: string | null;
  onToast: (msg: string) => void;
  onRename: (m: Member) => void;
  onSetIdentity: (m: Member) => void;
  onToggleActive: (m: Member) => void;
  onIncludeMember: (m: Member) => void;
}) {
  const missingByMember = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of group.expenses) {
      for (const m of getLateJoiners(group, e)) map.set(m.id, (map.get(m.id) ?? 0) + 1);
    }
    return map;
  }, [group]);

  return (
    <>
      <p className="small-note" style={{ margin: '2px 4px 12px' }}>
        {group.members.filter((m) => m.active).length} membri attivi · codice gruppo{' '}
        <strong style={{ color: 'var(--ink)', letterSpacing: '0.12em' }}>{group.joinCode}</strong>
      </p>
      {group.members.map((m) => {
        const bal = balances[m.id] ?? 0;
        const missing = missingByMember.get(m.id) ?? 0;
        const isMe = myMemberId === m.id;
        return (
          <div key={m.id} style={{ marginBottom: 10 }}>
            <div className="person-row" style={{ marginBottom: 0, ...(m.active ? {} : { opacity: 0.65 }) }}>
              <Avatar member={m} />
              <div className="person-main">
                <div className="person-name">
                  {m.name}
                  {isMe && <span className="you">Tu</span>}
                  {!m.active && <span className="tag">inattivo</span>}
                </div>
                <div className="person-sub">
                  entrato il {formatDate(m.joinedAt)} · saldo{' '}
                  <strong style={{ color: bal > 0 ? 'var(--green)' : bal < 0 ? 'var(--red)' : 'var(--ink-3)' }}>
                    {bal === 0 ? 'in pari' : formatMoney(bal, group.currency, true)}
                  </strong>
                </div>
              </div>
              <div className="row-actions">
                {!isMe && (
                  <button
                    type="button"
                    className="mini-btn"
                    title="Questo sono io"
                    aria-label={`Imposta ${m.name} come utente corrente`}
                    onClick={() => {
                      onSetIdentity(m);
                      onToast(`Ora sei ${m.name}`);
                    }}
                  >
                    <UserCheck />
                  </button>
                )}
                <button type="button" className="mini-btn" title="Rinomina" aria-label={`Rinomina ${m.name}`} onClick={() => onRename(m)}>
                  <Pencil />
                </button>
                <button
                  type="button"
                  className="mini-btn danger"
                  title={m.active ? 'Disattiva' : 'Riattiva'}
                  aria-label={`${m.active ? 'Disattiva' : 'Riattiva'} ${m.name}`}
                  onClick={() => onToggleActive(m)}
                >
                  {m.active ? <UserMinus /> : <UserPlus />}
                </button>
              </div>
            </div>
            {missing > 0 && (
              <div className="late-banner" style={{ margin: '8px 2px 0' }}>
                <UserPlus />
                <span>
                  {m.name} non è nelle ultime <strong>{missing} spese</strong> (decisioni prese prima del suo ingresso).
                </span>
                <button type="button" className="btn btn-amber btn-sm" onClick={() => onIncludeMember(m)}>
                  Includi
                </button>
              </div>
            )}
          </div>
        );
      })}
      <p className="small-note" style={{ marginTop: 6 }}>
        Disattivare un membro non cancella le sue spese passate: puoi riattivarlo quando vuole. Per includere un nuovo membro
        anche nelle spese personalizzate (importi/percentuali), modifica direttamente la singola spesa.
      </p>
    </>
  );
}

function IdentitySheet({
  group,
  onPick,
  onJoinNew,
  onClose,
}: {
  group: Group;
  onPick: (m: Member) => void;
  onJoinNew: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(getSavedName());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = group.members.filter((m) => m.active);

  return (
    <Sheet title="Chi sei?" onClose={onClose}>
      <p className="hint" style={{ marginTop: 0 }}>
        Tocca il tuo nome per vedere subito il tuo saldo, oppure entra come nuovo membro.
      </p>
      {error && (
        <div className="error-banner">
          <AlertTriangle /> <span>{error}</span>
        </div>
      )}
      <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
        {active.map((m) => (
          <button key={m.id} type="button" className="person-row" style={{ marginBottom: 0, width: '100%', textAlign: 'left' }} onClick={() => onPick(m)}>
            <Avatar member={m} />
            <div className="person-main">
              <div className="person-name">{m.name}</div>
              <div className="person-sub">membro del gruppo</div>
            </div>
          </button>
        ))}
      </div>
      <div className="field">
        <label htmlFor="identity-new-name">Sono nuovo: il mio nome è</label>
        <input
          id="identity-new-name"
          className="input"
          placeholder="Es. Sara"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <button
        type="button"
        className="btn btn-primary btn-block"
        disabled={busy}
        onClick={() => {
          void (async () => {
            if (!name.trim()) {
              setError('Inserisci il tuo nome.');
              return;
            }
            setBusy(true);
            try {
              await onJoinNew(name.trim());
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Errore durante l’ingresso.');
            } finally {
              setBusy(false);
            }
          })();
        }}
      >
        <UserPlus /> {busy ? 'Ingresso…' : 'Entra come nuovo membro'}
      </button>
    </Sheet>
  );
}

function LateJoinersSheet({
  group,
  onConfirm,
  onClose,
}: {
  group: Group;
  onConfirm: (expenseIds: string[]) => Promise<void>;
  onClose: () => void;
}) {
  const missing = useMemo(() => getExpensesMissingLateJoiners(group), [group]);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(missing.filter((e) => e.splitMode === 'equal').map((e) => e.id)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Sheet
      title="Includi i nuovi membri"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Annulla
          </button>
          <button
            type="button"
            className="btn btn-amber"
            disabled={busy || selected.size === 0}
            onClick={() => {
              void (async () => {
                setBusy(true);
                try {
                  await onConfirm([...selected]);
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'Errore durante l’aggiornamento.');
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            {busy ? 'Aggiorno…' : `Includi in ${selected.size} spese`}
          </button>
        </>
      }
    >
      <p className="hint" style={{ marginTop: 0 }}>
        Scegli le spese in cui includere chi è arrivato dopo. Per le spese con importi personalizzati incluse qui la quota
        va poi impostata modificando la singola spesa.
      </p>
      {error && (
        <div className="error-banner">
          <AlertTriangle /> <span>{error}</span>
        </div>
      )}
      {missing.map((expense) => {
        const late = getLateJoiners(group, expense);
        const isOn = selected.has(expense.id);
        return (
          <div key={expense.id} className={`participant-row${isOn ? ' included' : ''}`}>
            <button
              type="button"
              className={`checkbox${isOn ? ' on' : ''}`}
              onClick={() => toggle(expense.id)}
              aria-pressed={isOn}
              aria-label={`Includi i nuovi membri in ${expense.description}`}
            >
              {isOn && <span style={{ fontSize: 15, lineHeight: 1 }}>✓</span>}
            </button>
            <div className="pname">
              {expense.description}
              <div className="person-sub">
                {formatMoney(expense.amountCents, group.currency)} · +{late.map((m) => m.name).join(', ')}
                {expense.splitMode !== 'equal' ? ' · personalizzata' : ''}
              </div>
            </div>
            <span className="tag">{MODE_LABELS[expense.splitMode]}</span>
          </div>
        );
      })}
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        onClick={() => setSelected(new Set(missing.map((e) => e.id)))}
      >
        Seleziona tutte
      </button>
    </Sheet>
  );
}

function RenameSheet({
  member,
  onClose,
  onSave,
}: {
  member: Member;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(member.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Sheet
      title="Rinomina membro"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Annulla
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => {
              void (async () => {
                if (!name.trim()) {
                  setError('Il nome non può essere vuoto.');
                  return;
                }
                setBusy(true);
                try {
                  await onSave(name.trim());
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'Errore.');
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            {busy ? 'Salvo…' : 'Salva'}
          </button>
        </>
      }
    >
      {error && (
        <div className="error-banner">
          <AlertTriangle /> <span>{error}</span>
        </div>
      )}
      <div className="field">
        <label htmlFor="rename-input">Nome</label>
        <input id="rename-input" className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
    </Sheet>
  );
}


function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('it-IT', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function ActivitySheet({ group, onClose }: { group: Group; onClose: () => void }) {
  const events = useMemo(() => {
    type Ev = { at: string; icon: 'expense' | 'join'; text: string; member?: Member; amountCents?: number };
    const list: Ev[] = [];
    const creatorId = group.members[0]?.id;
    for (const m of group.members) {
      if (m.id === creatorId) continue;
      list.push({ at: m.joinedAt, icon: 'join', member: m, text: `${m.name} si è unito al gruppo` });
    }
    for (const e of group.expenses) {
      const payer = group.members.find((m) => m.id === e.payerId);
      const verb = e.createdAt === e.updatedAt ? 'ha aggiunto' : 'ha aggiornato';
      list.push({
        at: e.updatedAt,
        icon: 'expense',
        member: payer,
        amountCents: e.amountCents,
        text: `${payer?.name ?? 'Qualcuno'} ${verb} «${e.description}»`,
      });
    }
    return list.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25);
  }, [group]);

  return (
    <Sheet title="Attività recenti" onClose={onClose}>
      {events.length === 0 && <p className="hint" style={{ marginTop: 0 }}>Nessuna attività recente in questo gruppo.</p>}
      <div style={{ display: 'grid', gap: 10 }}>
        {events.map((ev, i) => (
          <div key={i} className="person-row" style={{ marginBottom: 0 }}>
            {ev.member ? (
              <Avatar member={ev.member} size="sm" />
            ) : (
              <Avatar member={{ id: 'x', name: '?', color: '#94a3b8', joinedAt: '', active: true }} size="sm" />
            )}
            <div className="person-main">
              <div style={{ fontWeight: 700, fontSize: 14.5 }}>{ev.text}</div>
              <div className="person-sub">{formatDateTime(ev.at)}</div>
            </div>
            {ev.amountCents !== undefined && (
              <div className="person-amt">{formatMoney(ev.amountCents, group.currency)}</div>
            )}
            {ev.icon === 'join' && <UserPlus style={{ color: 'var(--brand)', width: 18, height: 18 }} />}
          </div>
        ))}
      </div>
      <p className="small-note" style={{ marginTop: 12 }}>
        Per ricevere un avviso sul telefono quando arriva una spesa, attiva le <strong>notifiche push</strong> qui sopra nella
        pagina del gruppo.
      </p>
    </Sheet>
  );
}
