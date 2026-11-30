import React, { useEffect, useRef } from "react";

export interface MagicRingsProps {
  /** Primary ring stroke color (hex). */
  color?: string;
  /** Secondary ring stroke color blended across rings (hex). */
  colorTwo?: string;
  /** Ring animation mode. */
  motion?: "pulse" | "rotate" | "wave" | "static";
  /** Number of concentric rings to render. */
  ringCount?: number;
  /** Animation speed multiplier. */
  speed?: number;
  /** Base stroke width in CSS pixels. */
  lineThickness?: number;
  /** Glow intensity multiplier (0 disables shadow blur). */
  glow?: number;
  /** Target scale multiplier when pointer hovers the container. */
  hoverScale?: number;
  /** Emit an expanding ring burst on pointer click. */
  clickBurst?: boolean;
  /** Global canvas opacity override. */
  opacity?: number;
  /** Subtle mouse parallax attenuation factor (0..1). */
  parallax?: number;
  className?: string;
  style?: React.CSSProperties;
}

interface HexRGB {
  r: number;
  g: number;
  b: number;
}

interface BurstRipple {
  x: number;
  y: number;
  startTime: number;
}

function parseHexColor(hex: string): HexRGB {
  const cleaned = hex.replace("#", "").trim();
  const normalized =
    cleaned.length === 3
      ? cleaned
          .split("")
          .map((c) => c + c)
          .join("")
      : cleaned.padEnd(6, "0").slice(0, 6);

  const num = parseInt(normalized, 16);
  if (Number.isNaN(num)) {
    return { r: 168, g: 85, b: 247 };
  }
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function lerpColor(a: HexRGB, b: HexRGB, t: number): HexRGB {
  const clamped = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r + (b.r - a.r) * clamped),
    g: Math.round(a.g + (b.g - a.g) * clamped),
    b: Math.round(a.b + (b.b - a.b) * clamped),
  };
}

/**
 * Interactive concentric glowing MagicRings canvas background.
 * Uses Canvas 2D with HiDPI scaling and parent-level pointer tracking so
 * hoverScale and clickBurst stay responsive even behind foreground hero text.
 */
export default function MagicRings({
  color = "#A855F7",
  colorTwo = "#6366F1",
  motion = "pulse",
  ringCount = 6,
  speed = 1,
  lineThickness = 2,
  glow = 1,
  hoverScale = 1.2,
  clickBurst = true,
  opacity = 1,
  parallax = 0.08,
  className = "",
  style,
}: MagicRingsProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const primaryRgb = parseHexColor(color);
    const secondaryRgb = parseHexColor(colorTwo);
    const safeRingCount = Math.max(1, Math.min(24, Math.round(ringCount)));

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = container.clientWidth || 800;
    let height = container.clientHeight || 500;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      if (!container || !canvas) return;
      width = Math.max(1, container.clientWidth);
      height = Math.max(1, container.clientHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    };
    resize();

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    resizeObserver?.observe(container);

    let targetMouseX = 0;
    let targetMouseY = 0;
    let currentMouseX = 0;
    let currentMouseY = 0;
    let isHovered = false;
    let currentScale = 1;
    let burstCount = 0;
    const bursts: BurstRipple[] = [];

    // Listen on the nearest section wrapper so interactive text overlays do not block hover/click effects
    const eventHost: HTMLElement =
      (container.closest("section") as HTMLElement) || container;

    const handlePointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      targetMouseX = Math.max(-0.6, Math.min(0.6, nx));
      targetMouseY = Math.max(-0.6, Math.min(0.6, ny));
      isHovered = true;
    };

    const handlePointerLeave = () => {
      isHovered = false;
      targetMouseX = 0;
      targetMouseY = 0;
    };

    const handleClick = (e: MouseEvent) => {
      if (!clickBurst) return;
      const rect = container.getBoundingClientRect();
      bursts.push({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        startTime: performance.now(),
      });
      burstCount = 1;
      if (bursts.length > 6) {
        bursts.shift();
      }
    };

    eventHost.addEventListener("pointermove", handlePointerMove, { passive: true });
    eventHost.addEventListener("pointerleave", handlePointerLeave);
    eventHost.addEventListener("click", handleClick);

    const startTime = performance.now();
    let rafId = 0;

    const renderFrame = (now: number) => {
      const elapsedSec = prefersReducedMotion ? 0 : ((now - startTime) / 1000) * speed;

      // Smoothly interpolate hover scale and mouse parallax
      const targetScale = isHovered ? hoverScale : 1;
      currentScale += (targetScale - currentScale) * 0.08;
      currentMouseX += (targetMouseX - currentMouseX) * 0.08;
      currentMouseY += (targetMouseY - currentMouseY) * 0.08;
      burstCount *= 0.92;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.globalAlpha = opacity;

      const minDim = Math.min(width, height);
      const maxDim = Math.max(width, height);
      const centerX = width * 0.5 + currentMouseX * width * parallax;
      const centerY = height * 0.5 + currentMouseY * height * parallax;

      // Soft ambient dual-color halo so concentric rings stay cohesive in both light & dark themes
      const haloRadius = Math.max(minDim * 0.52, maxDim * 0.36) * currentScale;
      const haloGrad = ctx.createRadialGradient(
        centerX,
        centerY,
        haloRadius * 0.08,
        centerX,
        centerY,
        haloRadius,
      );
      haloGrad.addColorStop(0, `rgba(${primaryRgb.r}, ${primaryRgb.g}, ${primaryRgb.b}, 0.07)`);
      haloGrad.addColorStop(0.55, `rgba(${secondaryRgb.r}, ${secondaryRgb.g}, ${secondaryRgb.b}, 0.09)`);
      haloGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = haloGrad;
      ctx.fillRect(0, 0, width, height);

      const innerBaseRadius = minDim * 0.17 * currentScale;
      const ringGap = Math.max(26, (minDim * 0.36) / safeRingCount) * currentScale;

      for (let i = 0; i < safeRingCount; i++) {
        const progress = safeRingCount === 1 ? 0 : i / (safeRingCount - 1);
        const rgb = lerpColor(primaryRgb, secondaryRgb, progress);

        const phase = i * 0.65;
        let radiusOffset = 0;
        let angleOffset = 0;
        let strokeAlpha = 0.58 - progress * 0.28;

        if (motion === "pulse") {
          const wave = Math.sin(elapsedSec * 1.4 - phase);
          radiusOffset = wave * (8 + i * 2.5);
          strokeAlpha += wave * 0.1;
        } else if (motion === "wave") {
          radiusOffset = Math.sin(elapsedSec * 1.8 + i * 1.1) * 12;
          angleOffset = Math.sin(elapsedSec * 0.9 + i * 0.4) * 0.35;
        } else if (motion === "rotate") {
          angleOffset = elapsedSec * (i % 2 === 0 ? 0.45 : -0.35) + phase;
        }

        const radius = Math.max(
          16,
          innerBaseRadius + i * ringGap + radiusOffset + burstCount * 10,
        );

        const ringGradient = ctx.createLinearGradient(
          centerX - radius * Math.cos(angleOffset),
          centerY - radius * Math.sin(angleOffset),
          centerX + radius * Math.cos(angleOffset),
          centerY + radius * Math.sin(angleOffset),
        );
        ringGradient.addColorStop(
          0,
          `rgba(${primaryRgb.r}, ${primaryRgb.g}, ${primaryRgb.b}, ${Math.min(0.9, strokeAlpha + 0.15)})`,
        );
        ringGradient.addColorStop(
          0.5,
          `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.max(0.18, strokeAlpha)})`,
        );
        ringGradient.addColorStop(
          1,
          `rgba(${secondaryRgb.r}, ${secondaryRgb.g}, ${secondaryRgb.b}, ${Math.min(0.9, strokeAlpha + 0.15)})`,
        );

        ctx.save();
        ctx.beginPath();
        ctx.arc(
          centerX + currentMouseX * (i + 1) * 4,
          centerY + currentMouseY * (i + 1) * 4,
          radius,
          0,
          Math.PI * 2,
        );
        ctx.strokeStyle = ringGradient;
        ctx.lineWidth = Math.max(0.75, lineThickness * (1 - progress * 0.18));
        if (glow > 0) {
          ctx.shadowColor = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.55)`;
          ctx.shadowBlur = 12 * glow;
        }
        ctx.stroke();
        ctx.restore();
      }

      // Render interactive click-burst expanding rings
      for (let b = bursts.length - 1; b >= 0; b--) {
        const burst = bursts[b];
        const ageSec = (now - burst.startTime) / 1000;
        const durationSec = 1.05;
        if (ageSec >= durationSec) {
          bursts.splice(b, 1);
          continue;
        }
        const t = ageSec / durationSec;
        const easeOut = 1 - Math.pow(1 - t, 3);
        const burstRadius = 18 + easeOut * minDim * 0.42;
        const burstAlpha = (1 - t) * 0.72;

        ctx.save();
        ctx.beginPath();
        ctx.arc(burst.x, burst.y, burstRadius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${primaryRgb.r}, ${primaryRgb.g}, ${primaryRgb.b}, ${burstAlpha})`;
        ctx.lineWidth = Math.max(1, lineThickness * (1.2 - t * 0.7));
        if (glow > 0) {
          ctx.shadowColor = `rgba(${secondaryRgb.r}, ${secondaryRgb.g}, ${secondaryRgb.b}, ${burstAlpha})`;
          ctx.shadowBlur = 16 * glow;
        }
        ctx.stroke();
        ctx.restore();
      }

      if (!prefersReducedMotion || bursts.length > 0) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    rafId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      eventHost.removeEventListener("pointermove", handlePointerMove);
      eventHost.removeEventListener("pointerleave", handlePointerLeave);
      eventHost.removeEventListener("click", handleClick);
    };
  }, [
    color,
    colorTwo,
    motion,
    ringCount,
    speed,
    lineThickness,
    glow,
    hoverScale,
    clickBurst,
    opacity,
    parallax,
  ]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={`relative w-full h-full overflow-hidden select-none ${className}`}
      style={{ width: "100%", height: "100%", position: "relative", ...style }}
    >
      <canvas
        ref={canvasRef}
        className="block w-full h-full"
        style={{ width: "100%", height: "100%" }}
      />
    </div>
  );
}
