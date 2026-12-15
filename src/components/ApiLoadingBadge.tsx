import {useEffect, useRef, useState} from 'react';
import {Loader2} from 'lucide-react';
import {subscribeApiLoading} from '../api';

export function ApiLoadingBadge() {
  const [visible, setVisible] = useState(false);
  const shownAtRef = useRef<number>(0);

  useEffect(() => {
    let pending = false;
    let showTimer: number | null = null;
    let hideTimer: number | null = null;

    const clearTimers = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
      if (hideTimer !== null) {
        window.clearTimeout(hideTimer);
        hideTimer = null;
      }
    };

    const unsubscribe = subscribeApiLoading((isPending) => {
      pending = isPending;
      if (pending) {
        if (hideTimer !== null) {
          window.clearTimeout(hideTimer);
          hideTimer = null;
        }
        if (showTimer === null) {
          showTimer = window.setTimeout(() => {
            showTimer = null;
            if (pending) {
              shownAtRef.current = Date.now();
              setVisible(true);
            }
          }, 180);
        }
      } else {
        if (showTimer !== null) {
          window.clearTimeout(showTimer);
          showTimer = null;
        }
        if (shownAtRef.current > 0) {
          const elapsed = Date.now() - shownAtRef.current;
          const remaining = Math.max(0, 260 - elapsed);
          hideTimer = window.setTimeout(() => {
            hideTimer = null;
            if (!pending) {
              shownAtRef.current = 0;
              setVisible(false);
            }
          }, remaining);
        } else {
          setVisible(false);
        }
      }
    });

    return () => {
      clearTimers();
      unsubscribe();
    };
  }, []);

  if (!visible) return null;

  return (
    <div
      dir="rtl"
      role="status"
      aria-live="polite"
      className="fixed top-[60px] sm:top-[72px] left-1/2 -translate-x-1/2 z-40 pointer-events-none"
    >
      <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl border border-[#e3d7b8] dark:border-[#d4af37]/35 bg-white/95 dark:bg-[#151310]/95 backdrop-blur-md shadow-sm text-xs font-medium text-[#655942] dark:text-[#e6dcc6] whitespace-nowrap">
        <Loader2
          className="w-3.5 h-3.5 animate-spin text-[#9a6f1a] dark:text-[#d4af37] shrink-0"
          aria-hidden="true"
        />
        <span>جارٍ التحميل...</span>
      </div>
    </div>
  );
}
