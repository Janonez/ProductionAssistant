import { useEffect, useState } from "react";

interface LiquidGlassOpticsProps {
  /** 允许在设置或低配机环境下关闭 SVG 边缘折射，平滑回退为纯 CSS 毛玻璃 */
  enableRefraction?: boolean;
}

function buildBevelDisplacementMap(
  width: number,
  height: number,
  bezelRatio: number,
  cornerRadius: number,
  lensBoost: number
): string {
  const canvas = document.createElement("canvas");
  if (
    typeof navigator !== "undefined" &&
    /\bjsdom\b/i.test(navigator.userAgent) &&
    !("mock" in canvas.getContext)
  ) {
    return "";
  }
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  const img = ctx.createImageData(width, height);
  const { data } = img;
  const halfW = width / 2;
  const halfH = height / 2;
  const r = Math.min(cornerRadius, halfW - 1, halfH - 1);
  const bx = halfW - r;
  const by = halfH - r;
  const bezelPx = Math.max(4, Math.min(halfW, halfH) * bezelRatio);

  for (let y = 0; y < height; y++) {
    const py = y - halfH + 0.5;
    const ay = Math.abs(py);
    for (let x = 0; x < width; x++) {
      const px = x - halfW + 0.5;
      const ax = Math.abs(px);

      const qx = ax - bx;
      const qy = ay - by;
      const sd =
        Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
        Math.min(Math.max(qx, qy), 0) -
        r;

      let dx = 0;
      let dy = 0;

      if (sd < 0) {
        const distFromEdge = -sd;
        let nx = 0;
        let ny = 0;
        if (qx > 0 && qy > 0) {
          const len = Math.hypot(qx, qy) || 1;
          nx = (qx / len) * Math.sign(px);
          ny = (qy / len) * Math.sign(py);
        } else if (qx > qy) {
          nx = Math.sign(px);
        } else {
          ny = Math.sign(py);
        }

        if (distFromEdge < bezelPx) {
          const t = 1 - distFromEdge / bezelPx;
          const curve = Math.sin(t * Math.PI * 0.5);
          const bend = curve * curve;
          dx += nx * bend * 0.85;
          dy += ny * bend * 0.85;
        }

        if (lensBoost > 0) {
          dx += (px / halfW) * lensBoost;
          dy += (py / halfH) * lensBoost;
        }
      }

      const idx = (y * width + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(128 + dx * 127)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + dy * 127)));
      data[idx + 2] = 128;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

export function LiquidGlassOptics({ enableRefraction = true }: LiquidGlassOpticsProps) {
  const [maps, setMaps] = useState<{ refract: string; droplet: string } | null>(null);

  // 1. 生成边缘位移贴图并按开关控制 :root.supports-svg-refract
  useEffect(() => {
    const root = document.documentElement;
    if (!enableRefraction) {
      setMaps(null);
      root.classList.remove("supports-svg-refract");
      return;
    }

    try {
      const refract = buildBevelDisplacementMap(256, 96, 0.42, 44, 0.04);
      const droplet = buildBevelDisplacementMap(128, 80, 0.55, 38, 0.24);
      if (refract && droplet) {
        setMaps({ refract, droplet });
        root.classList.add("supports-svg-refract");
      } else {
        setMaps(null);
        root.classList.remove("supports-svg-refract");
      }
    } catch {
      setMaps(null);
      root.classList.remove("supports-svg-refract");
    }

    return () => {
      root.classList.remove("supports-svg-refract");
    };
  }, [enableRefraction]);

  // 2. rAF 节流的指针微高光（尊重 prefers-reduced-motion 与 reduce-transparency）
  useEffect(() => {
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let frameId: number | null = null;
    let pendingTarget: HTMLElement | null = null;
    let clientX = 0;
    let clientY = 0;

    const flush = () => {
      frameId = null;
      if (!pendingTarget) return;
      const rect = pendingTarget.getBoundingClientRect();
      pendingTarget.style.setProperty("--mx", `${clientX - rect.left}px`);
      pendingTarget.style.setProperty("--my", `${clientY - rect.top}px`);
      pendingTarget = null;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (
        reducedMotion?.matches ||
        document.documentElement.classList.contains("reduce-transparency")
      ) {
        return;
      }
      const el = (e.target as HTMLElement | null)?.closest?.(".lg-surface") as HTMLElement | null;
      if (!el) return;
      pendingTarget = el;
      clientX = e.clientX;
      clientY = e.clientY;
      if (frameId === null) {
        frameId = window.requestAnimationFrame(flush);
      }
    };

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      document.removeEventListener("pointermove", onPointerMove);
      if (frameId !== null) window.cancelAnimationFrame(frameId);
    };
  }, []);

  if (!enableRefraction || !maps) return null;

  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      style={{
        position: "absolute",
        width: 0,
        height: 0,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      <defs>
        <filter id="lg-refract" x="-4%" y="-4%" width="108%" height="108%" colorInterpolationFilters="sRGB">
          <feImage
            href={maps.refract}
            x="0"
            y="0"
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            result="bevelMap"
          />
          <feDisplacementMap in="SourceGraphic" in2="bevelMap" scale="11" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <filter id="lg-droplet" x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
          <feImage
            href={maps.droplet}
            x="0"
            y="0"
            width="100%"
            height="100%"
            preserveAspectRatio="none"
            result="lensMap"
          />
          <feDisplacementMap in="SourceGraphic" in2="lensMap" scale="16" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
  );
}
