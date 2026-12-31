import { Check, Copy, Link2, QrCode, Share2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { getServerUrl, isNative } from '../api.js';
import type { Group } from '../../shared/types.js';
import { Sheet } from './ui.tsx';

export function joinLinkFor(group: Group): string | null {
  const base = getServerUrl();
  if (!base) return null;
  try {
    const url = new URL(base);
    if (isNative() && (url.hostname === 'localhost' || url.protocol.startsWith('capacitor'))) return null;
    return `${url.origin}/g/${group.joinCode}`;
  } catch {
    return null;
  }
}

export function InviteSheet({ group, onClose, onToast }: { group: Group; onClose: () => void; onToast: (msg: string) => void }) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const link = joinLinkFor(group);

  useEffect(() => {
    if (link) {
      QRCode.toDataURL(link, { width: 420, margin: 1, errorCorrectionLevel: 'M' })
        .then(setQrDataUrl)
        .catch(() => setQrDataUrl(null));
    }
  }, [link]);

  const copyText = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(what);
    onToast(what === 'code' ? 'Codice copiato' : 'Link copiato');
    setTimeout(() => setCopied(null), 2000);
  };

  const share = async () => {
    const text = link ?? `Unisciti al gruppo "${group.name}" su XSplit con il codice ${group.joinCode}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: `XSplit · ${group.name}`, text, url: link ?? undefined });
      } catch {
        /* dismissed */
      }
    } else if (link) {
      void copyText(link, 'link');
    }
  };

  return (
    <Sheet title="Invita al gruppo" onClose={onClose}>
      <p className="hint" style={{ marginTop: 0 }}>
        Condividi uno di questi metodi: chiunque lo usi entra nel gruppo «{group.name}» inserendo il proprio nome.
      </p>

      {link && (
        <>
          <div className="qr-box">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="QR code per unirsi al gruppo" />
            ) : (
              <QrCode style={{ width: 64, height: 64, color: 'var(--ink-3)' }} />
            )}
          </div>
          <div className="link-row">
            <input className="input" readOnly value={link} aria-label="Link di invito" onFocus={(e) => e.target.select()} />
            <button type="button" className="btn btn-ghost" onClick={() => void copyText(link, 'link')}>
              {copied === 'link' ? <Check /> : <Copy />} {copied === 'link' ? 'Copiato' : 'Copia'}
            </button>
          </div>
        </>
      )}

      <div className="section-label" style={{ marginTop: 16 }}>oppure codice gruppo</div>
      <div className="join-code">{group.joinCode}</div>
      <button type="button" className="btn btn-sky btn-block" onClick={() => void copyText(group.joinCode, 'code')}>
        {copied === 'code' ? <Check /> : <Copy />} {copied === 'code' ? 'Codice copiato' : 'Copia codice'}
      </button>

      <div className="invite-methods">
        <button type="button" className="btn btn-pink btn-block" onClick={() => void share()}>
          <Share2 /> Condividi invito
        </button>
        {link && (
          <p className="method-note">
            <Link2 style={{ width: 13, height: 13, verticalAlign: -2 }} /> Il link apre XSplit già pronto per entrare nel gruppo.
          </p>
        )}
        {!link && (
          <p className="method-note">
            Per usare link e QR imposta l'indirizzo del server XSplit nelle impostazioni dell'app.
          </p>
        )}
      </div>
    </Sheet>
  );
}
