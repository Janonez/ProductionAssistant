import { useCallback, useEffect, useRef, useState } from "react";

interface FloatingToastProps {
  message: string;
  visible: boolean;
}

export function FloatingToast({ message, visible }: FloatingToastProps) {
  return (
    <div
      className="lg-toast-host"
      data-visible={visible ? "true" : "false"}
      role="status"
      aria-live="polite"
    >
      <div className="lg-toast-pill">
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#30D158"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <path d="M20 6 9 17l-5-5" />
        </svg>
        <span>{message}</span>
      </div>
    </div>
  );
}

export function useFloatingToast(durationMs = 2100) {
  const [state, setState] = useState({ message: "", visible: false });
  const timerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (message: string) => {
      setState({ message, visible: true });
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setState((prev) => ({ ...prev, visible: false }));
      }, durationMs);
    },
    [durationMs]
  );

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  return { toast: state, showToast };
}
