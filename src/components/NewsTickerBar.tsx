import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Megaphone} from 'lucide-react';
import type {NewsTickerItem} from '../types';

interface NewsTickerBarProps {
  enabled: boolean;
  speedPxPerSec: number;
  items: NewsTickerItem[];
  label?: string;
}

export function NewsTickerBar({
  enabled,
  speedPxPerSec,
  items,
  label = 'آخر الأخبار',
}: NewsTickerBarProps) {
  const activeItems = useMemo(
    () => items.filter((item) => item.isActive && item.text.trim().length > 0),
    [items],
  );

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const unitRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const animationRef = useRef<Animation | null>(null);

  const [metrics, setMetrics] = useState<{
    unitWidth: number;
    repeatCount: number;
  }>({
    unitWidth: 0,
    repeatCount: 2,
  });

  const itemsSignature = useMemo(
    () => activeItems.map((item) => `${item.id}:${item.text}`).join('|'),
    [activeItems],
  );

  useLayoutEffect(() => {
    if (!enabled || activeItems.length === 0) return;

    const measure = () => {
      const viewport = viewportRef.current;
      const unit = unitRef.current;
      if (!viewport || !unit) return;

      const viewportWidth = viewport.getBoundingClientRect().width;
      const unitWidth = unit.getBoundingClientRect().width;
      if (viewportWidth <= 0 || unitWidth <= 0) return;

      const repeatCount = Math.max(
        2,
        Math.min(20, Math.ceil(viewportWidth / unitWidth) + 2),
      );
      setMetrics((prev) =>
        Math.abs(prev.unitWidth - unitWidth) < 0.5 &&
        prev.repeatCount === repeatCount
          ? prev
          : {unitWidth, repeatCount},
      );
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => measure());
      if (viewportRef.current) observer.observe(viewportRef.current);
      if (unitRef.current) observer.observe(unitRef.current);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [enabled, activeItems.length, itemsSignature]);

  useEffect(() => {
    animationRef.current?.cancel();
    animationRef.current = null;

    if (!enabled || activeItems.length === 0 || metrics.unitWidth <= 0) {
      return;
    }

    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const track = trackRef.current;
    if (!track || typeof track.animate !== 'function') return;

    const safeSpeed = Math.max(15, Math.min(250, speedPxPerSec || 75));
    const durationMs = Math.max(
      1800,
      Math.round((metrics.unitWidth / safeSpeed) * 1000),
    );

    const animation = track.animate(
      [
        {transform: 'translate3d(0, 0, 0)'},
        {transform: `translate3d(${metrics.unitWidth}px, 0, 0)`},
      ],
      {
        duration: durationMs,
        iterations: Infinity,
        easing: 'linear',
      },
    );

    animationRef.current = animation;
    return () => {
      animation.cancel();
      if (animationRef.current === animation) {
        animationRef.current = null;
      }
    };
  }, [enabled, activeItems.length, metrics.unitWidth, speedPxPerSec, itemsSignature]);

  if (!enabled || activeItems.length === 0) {
    return null;
  }

  const copies = Array.from({length: metrics.repeatCount}, (_, i) => i);

  return (
    <div
      dir="rtl"
      role="region"
      aria-label="شريط الأخبار"
      className="w-full border-t border-[#efe7d4] dark:border-[#d4af37]/15 bg-[#f7f2e4]/95 dark:bg-[#14120e]/95 transition-colors duration-200"
      onMouseEnter={() => animationRef.current?.pause()}
      onMouseLeave={() => animationRef.current?.play()}
    >
      <div className="mx-auto max-w-[1280px] px-4 sm:px-10 h-8 sm:h-9 flex items-center gap-2.5 overflow-hidden">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-gradient-to-br from-[#c89b3c] to-[#9a6f1a] dark:from-[#e4c15a] dark:to-[#b5882a] text-white dark:text-[#0a0a09] text-[10.5px] sm:text-[11px] font-semibold whitespace-nowrap shrink-0 shadow-2xs">
          <Megaphone className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </span>

        <div
          ref={viewportRef}
          className="relative flex-1 h-full overflow-hidden flex items-center [mask-image:linear-gradient(to_right,transparent,black_24px,black_calc(100%-24px),transparent)]"
        >
          <div
            ref={trackRef}
            className="flex flex-row items-center w-max will-change-transform"
          >
            {copies.map((copyIndex) => (
              <div
                key={copyIndex}
                ref={copyIndex === 0 ? unitRef : undefined}
                aria-hidden={copyIndex > 0 ? true : undefined}
                className="flex flex-row items-center shrink-0"
              >
                {activeItems.map((item) => (
                  <span
                    key={`${copyIndex}-${item.id}`}
                    className="inline-flex items-center gap-3 pl-6 text-xs font-medium text-[#3b3325] dark:text-[#ece4d3] whitespace-nowrap"
                  >
                    <span>{item.text}</span>
                    <span
                      aria-hidden="true"
                      className="text-[9px] text-[#b5882a] dark:text-[#d4af37]"
                    >
                      ◆
                    </span>
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
