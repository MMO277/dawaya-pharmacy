import { useEffect, useRef, useState } from 'react';
import {
  BARCODE_FORMATS, barcodeDetectorSupported, normalizeBarcode,
  pickBarcode, scannerErrorMessage,
} from './barcodeScanner.ts';

/**
 * Staging-only camera barcode scanner (native BarcodeDetector, no
 * new dependency). Rendered only behind
 * BARCODE_SCANNER_STAGING_ENABLED in App.tsx. Manual entry is
 * always shown, including on unsupported browsers and after a
 * camera-permission denial. The camera stream is stopped on
 * detection, on close, and on unmount.
 */
export function BarcodeScanner({ onDetected, onClose }: {
  onDetected: (barcode: string) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const [status, setStatus] = useState<'idle' | 'scanning' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const [manual, setManual] = useState('');

  const stop = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  };

  useEffect(() => stop, []);

  const fail = (error: unknown) => {
    stop();
    setStatus('error');
    setMessage(scannerErrorMessage(error));
  };

  const start = async () => {
    setMessage('');
    if (!barcodeDetectorSupported(window)) {
      fail(Object.assign(new Error('unsupported'), { name: 'BarcodeDetectorUnsupported' }));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' }, audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) { stop(); return; }
      video.srcObject = stream;
      await video.play();
      let detector: any;
      try {
        detector = new (window as any).BarcodeDetector({ formats: BARCODE_FORMATS });
      } catch {
        detector = new (window as any).BarcodeDetector();
      }
      setStatus('scanning');
      const tick = async () => {
        if (!streamRef.current || !videoRef.current) return;
        try {
          const found = pickBarcode(await detector.detect(videoRef.current));
          if (found) {
            stop();
            setStatus('idle');
            onDetected(found.value);
            return;
          }
        } catch {
          // A single failed frame is not fatal; keep scanning.
        }
        timerRef.current = window.setTimeout(() => void tick(), 250);
      };
      void tick();
    } catch (error) {
      fail(error);
    }
  };

  const submitManual = () => {
    const normalized = normalizeBarcode(manual);
    if (!normalized.ok) {
      setStatus('error');
      setMessage(normalized.error || 'الباركود غير صالح.');
      return;
    }
    stop();
    onDetected(normalized.value);
  };

  return (
    <article className="card" aria-label="مسح الباركود بالكاميرا (تجريبي)">
      <div className="row between wrap">
        <h3>مسح باركود بالكاميرا</h3>
        <span className="pill warn">بيئة تجربة بس</span>
      </div>
      <p className="muted">
        وجّه الكاميرا الخلفية لباركود العلبة، وأول ما يتلقط هيتبحث بيه في المخزون.
        لو الكاميرا مش متاحة أو الإذن اترفض، اكتب الرقم يدويًا.
      </p>
      <video
        ref={videoRef}
        playsInline
        muted
        aria-label="معاينة الكاميرا لمسح الباركود"
        style={{
          width: '100%', maxHeight: 320, objectFit: 'cover',
          borderRadius: 12, background: '#111', display: status === 'scanning' ? 'block' : 'none',
        }}
      />
      {message && <p className="pill warn" role="alert">{message}</p>}
      <div className="row wrap">
        {status === 'scanning'
          ? <button onClick={() => { stop(); setStatus('idle'); }}>إيقاف الكاميرا</button>
          : <button className="primary" onClick={() => void start()}>تشغيل الكاميرا</button>}
        <button onClick={() => { stop(); onClose(); }}>إغلاق</button>
      </div>
      <div className="row wrap">
        <input
          className="grow"
          inputMode="numeric"
          dir="ltr"
          aria-label="إدخال الباركود يدويًا"
          placeholder="اكتب الباركود يدويًا…"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submitManual(); }}
        />
        <button className="primary" onClick={submitManual}>بحث بالباركود</button>
      </div>
    </article>
  );
}
