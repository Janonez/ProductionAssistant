import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface LiquidSegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
}

export function LiquidSegmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
}: LiquidSegmentedProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const liquidTimerRef = useRef<number | null>(null);
  const clearTimerRef = useRef<number | null>(null);
  const pointerTimerRef = useRef<number | null>(null);
  const [thumbStyle, setThumbStyle] = useState<{ x: number; width: number; scale: string }>({
    x: 0,
    width: 0,
    scale: "scale(1)",
  });
  const [isLiquid, setIsLiquid] = useState(false);

  const measureThumb = useCallback(
    (animateLiquid: boolean) => {
      const activeBtn = btnRefs.current[value];
      if (!activeBtn) return;

      const x = activeBtn.offsetLeft - 3;
      const width = activeBtn.offsetWidth;
      const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;

      if (animateLiquid && !reducedMotion) {
        setIsLiquid(true);
        setThumbStyle({ x, width, scale: "scale(1.05, 1.12)" });
        if (liquidTimerRef.current) window.clearTimeout(liquidTimerRef.current);
        if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
        liquidTimerRef.current = window.setTimeout(() => {
          liquidTimerRef.current = null;
          setThumbStyle({ x, width, scale: "scale(1)" });
          clearTimerRef.current = window.setTimeout(() => {
            clearTimerRef.current = null;
            setIsLiquid(false);
          }, 140);
        }, 220);
      } else {
        setThumbStyle({ x, width, scale: "scale(1)" });
      }
    },
    [value]
  );

  const hasMountedRef = useRef(false);
  useLayoutEffect(() => {
    measureThumb(hasMountedRef.current);
    hasMountedRef.current = true;
  }, [measureThumb]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureThumb(false));
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [measureThumb]);

  useEffect(() => {
    return () => {
      if (liquidTimerRef.current) window.clearTimeout(liquidTimerRef.current);
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
      if (pointerTimerRef.current) window.clearTimeout(pointerTimerRef.current);
    };
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (options.length === 0) return;
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % options.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + options.length) % options.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = options.length - 1;
    else return;

    e.preventDefault();
    const nextOption = options[nextIdx];
    onChange(nextOption.value);
    btnRefs.current[nextOption.value]?.focus();
  };

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`lg-segmented ${className}`.trim()}
    >
      <div
        aria-hidden="true"
        className={`lg-seg-thumb ${isLiquid ? "is-liquid" : ""}`.trim()}
        style={{
          width: thumbStyle.width ? `${thumbStyle.width}px` : undefined,
          transform: `translateX(${thumbStyle.x}px) ${thumbStyle.scale}`,
        }}
      />
      {options.map((opt, idx) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              btnRefs.current[opt.value] = node;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className="lg-seg-btn"
            onPointerDown={() => {
              const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
              if (!reducedMotion) setIsLiquid(true);
            }}
            onPointerUp={() => {
              if (!liquidTimerRef.current) {
                if (pointerTimerRef.current) window.clearTimeout(pointerTimerRef.current);
                pointerTimerRef.current = window.setTimeout(() => {
                  pointerTimerRef.current = null;
                  setIsLiquid(false);
                }, 120);
              }
            }}
            onClick={() => {
              if (!selected) onChange(opt.value);
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
