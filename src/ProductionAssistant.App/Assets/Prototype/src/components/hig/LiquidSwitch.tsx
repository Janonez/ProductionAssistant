import { useEffect, useRef, useState } from "react";

interface LiquidSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  ariaLabel: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}

export function LiquidSwitch({
  checked,
  onCheckedChange,
  ariaLabel,
  id,
  disabled = false,
  className = "",
}: LiquidSwitchProps) {
  const [isLiquid, setIsLiquid] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleToggle = () => {
    if (disabled) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    if (!reducedMotion) {
      setIsLiquid(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setIsLiquid(false);
      }, 260);
    }
    onCheckedChange(!checked);
  };

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={handleToggle}
      className={`lg-switch ${isLiquid ? "is-liquid" : ""} ${className}`.trim()}
    >
      <span className="lg-switch-thumb" aria-hidden="true" />
    </button>
  );
}
