import { Camera, ImagePlus, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { isNative } from '../api.js';

function decodeImageData(width: number, height: number, ctx: CanvasRenderingContext2D): string | null {
  const imageData = ctx.getImageData(0, 0, width, height);
  const code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
  return code?.data ?? null;
}

async function decodeImageSrc(src: string): Promise<string | null> {
  const img = new Image();
  img.src = src;
  await img.decode().catch(() => new Promise<void>((resolve) => { img.onload = () => resolve(); }));
  if (!img.width || !img.height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  return decodeImageData(canvas.width, canvas.height, ctx);
}

export function QrScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const doneRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const native = isNative();

  const finish = useCallback(
    (text: string) => {
      if (doneRef.current) return;
      doneRef.current = true;
      onResult(text);
    },
    [onResult],
  );

  const scanFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || doneRef.current) return;
    if (video.readyState === HTMLMediaElement.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const text = decodeImageData(canvas.width, canvas.height, ctx);
        if (text) {
          finish(text);
          return;
        }
      }
    }
    rafRef.current = requestAnimationFrame(scanFrame);
  }, [finish]);

  // Web: live camera scanning
  useEffect(() => {
    if (native) return undefined;
    let cancelled = false;
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setError('Questa fotocamera non è disponibile nel browser. Puoi caricare una foto del QR code.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        rafRef.current = requestAnimationFrame(scanFrame);
      } catch {
        if (!cancelled) {
          setError('Impossibile accedere alla fotocamera. Controlla i permessi oppure carica una foto del QR code.');
        }
      }
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [native, scanFrame]);

  const handleNativePhoto = useCallback(async () => {
    try {
      const { Camera: CapCamera, CameraSource, CameraResultType } = await import('@capacitor/camera');
      const photo = await CapCamera.getPhoto({
        source: CameraSource.Camera,
        resultType: CameraResultType.Uri,
        quality: 85,
      });
      if (!photo.webPath) {
        setError('Foto non valida, riprova.');
        return;
      }
      const text = await decodeImageSrc(photo.webPath);
      if (text) finish(text);
      else setError('Nessun QR code trovato nella foto. Riprova inquadrandolo bene.');
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (!/cancel|user cancelled/i.test(msg)) {
        setError('Impossibile leggere il QR code dalla foto.');
      }
    }
  }, [finish]);

  const handleFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      const url = URL.createObjectURL(file);
      try {
        const text = await decodeImageSrc(url);
        if (text) finish(text);
        else setError('Nessun QR code trovato in questa immagine.');
      } catch {
        setError('Impossibile leggere questa immagine.');
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    [finish],
  );

  return (
    <div className="scanner-overlay" role="dialog" aria-modal="true" aria-label="Scansiona QR code">
      <div className="scanner-head">
        <h2>Scansiona il QR del gruppo</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Chiudi scanner">
          <X />
        </button>
      </div>

      {native ? (
        <div className="scanner-view">
          <div style={{ textAlign: 'center', padding: '0 32px', maxWidth: 340 }}>
            <Camera style={{ width: 64, height: 64, margin: '0 auto 14px', display: 'block', color: '#a5b4fc' }} />
            <p style={{ color: 'rgba(255,255,255,0.85)', margin: 0 }}>
              Tocca il pulsante qui sotto per scattare una foto del QR code e leggere il codice del gruppo.
            </p>
          </div>
        </div>
      ) : (
        <div className="scanner-view">
          <video ref={videoRef} playsInline muted />
          <canvas ref={canvasRef} style={{ display: 'none' }} />
          <div className="scanner-frame" />
        </div>
      )}

      <div className="scanner-foot">
        {error && <p style={{ color: '#fda4af' }}>{error}</p>}
        {native ? (
          <button type="button" className="btn btn-primary" onClick={handleNativePhoto}>
            <Camera /> Scatta foto del QR
          </button>
        ) : (
          <>
            <p>Inquadra il QR code del gruppo nel riquadro.</p>
            <label className="btn scanner-file-label">
              <ImagePlus /> Carica foto del QR
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  void handleFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
          </>
        )}
      </div>
    </div>
  );
}
