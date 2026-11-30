import React, { useEffect, useRef } from "react";

export interface GradientASCIIProps {
  /** Gradient color stops mapped across luminance & vertical field position. */
  colors?: string[];
  /** Spatial field shape driving ASCII density distribution. */
  shape?: "horizon" | "wave" | "radial" | "grid";
  /** Character ramp ordered from lowest to highest visual density. */
  characters?: string;
  /** Grid cell pitch in CSS pixels. */
  cellSize?: number;
  /** Fill density factor (0..1). */
  density?: number;
  /** Animation speed multiplier. */
  speed?: number;
  /** Enable subtle cursor proximity perturbation. */
  interactive?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

function parseHex(hex: string): RGB {
  const clean = hex.replace("#", "").trim();
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean.padEnd(6, "0").slice(0, 6);
  const val = parseInt(full, 16);
  if (Number.isNaN(val)) return { r: 30, g: 63, b: 216 };
  return {
    r: (val >> 16) & 255,
    g: (val >> 8) & 255,
    b: val & 255,
  };
}

function samplePalette(palette: RGB[], t: number): RGB {
  if (palette.length === 0) return { r: 30, g: 63, b: 216 };
  if (palette.length === 1) return palette[0];
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (palette.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const a = palette[idx];
  const b = palette[Math.min(idx + 1, palette.length - 1)];
  return {
    r: Math.round(a.r + (b.r - a.r) * frac),
    g: Math.round(a.g + (b.g - a.g) * frac),
    b: Math.round(a.b + (b.b - a.b) * frac),
  };
}

/**
 * Interactive HiDPI Canvas ASCII gradient field background.
 * Supports `"horizon"` and harmonic shapes with crisp character-density ramping.
 */
export default function GradientASCII({
  colors = ["#1e3fd8", "#f6f8ff", "#a5d8ff", "#38bdf8"],
  shape = "horizon",
  characters = " =+xX0S8#@",
  cellSize = 18,
  density = 0.8,
  speed = 1,
  interactive = true,
  className = "",
  style,
}: GradientASCIIProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const colorsKey = colors.join(",");

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const palette = colors.map(parseHex);
    const ramp = characters.length > 0 ? characters : " =+xX0S8#@";
    const step = Math.max(8, Math.round(cellSize));
    const clampedDensity = Math.max(0.05, Math.min(1, density));

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = container.clientWidth || 1024;
    let height = container.clientHeight || 600;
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

    let pointerX = -9999;
    let pointerY = -9999;
    let smoothPointerX = -9999;
    let smoothPointerY = -9999;
    let pointerActive = false;

    const eventHost: HTMLElement =
      (container.closest("section") as HTMLElement) || container;

    const onPointerMove = (e: PointerEvent) => {
      if (!interactive) return;
      const rect = container.getBoundingClientRect();
      pointerX = e.clientX - rect.left;
      pointerY = e.clientY - rect.top;
      if (!pointerActive) {
        smoothPointerX = pointerX;
        smoothPointerY = pointerY;
        pointerActive = true;
      }
    };

    const onPointerLeave = () => {
      pointerActive = false;
    };

    if (interactive) {
      eventHost.addEventListener("pointermove", onPointerMove, { passive: true });
      eventHost.addEventListener("pointerleave", onPointerLeave);
    }

    const startTime = performance.now();
    let rafId = 0;

    const draw = (now: number) => {
      const t = prefersReducedMotion ? 0 : ((now - startTime) / 1000) * 0.65 * speed;

      if (pointerActive) {
        smoothPointerX += (pointerX - smoothPointerX) * 0.14;
        smoothPointerY += (pointerY - smoothPointerY) * 0.14;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const fontSize = Math.max(10, Math.round(step * 0.78));
      ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      const cols = Math.ceil(width / step);
      const rows = Math.ceil(height / step);

      for (let row = 0; row < rows; row++) {
        const ny = (row + 0.5) / Math.max(1, rows);
        const py = row * step + step * 0.5;

        for (let col = 0; col < cols; col++) {
          const nx = (col + 0.5) / Math.max(1, cols);
          const px = col * step + step * 0.5;

          let field = 0;

          if (shape === "horizon") {
            // Sweeping multi-harmonic horizon ridge across lower-mid viewport
            const ridgeY =
              0.6 +
              0.09 * Math.sin(nx * 4.2 + t * 0.9) +
              0.045 * Math.cos(nx * 8.5 - t * 1.25) +
              0.025 * Math.sin((nx + ny) * 6.0 + t * 0.6);

            const dist = Math.abs(ny - ridgeY);
            const bandBelow = ny >= ridgeY ? Math.exp(-Math.pow((ny - ridgeY) * 3.1, 2)) : 0;
            const horizonCrest = Math.exp(-Math.pow(dist * 6.8, 2));
            const atmosphericShimmer =
              0.22 * (0.5 + 0.5 * Math.sin(nx * 10.0 - ny * 7.0 + t * 1.1));

            field =
              horizonCrest * 0.85 +
              bandBelow * 0.62 +
              (ny > ridgeY ? 0.28 : 0.06) +
              atmosphericShimmer * 0.32;
          } else if (shape === "radial") {
            const dx = nx - 0.5;
            const dy = ny - 0.5;
            const d = Math.sqrt(dx * dx + dy * dy);
            field = 0.5 + 0.5 * Math.sin(d * 14 - t * 1.8) * Math.exp(-d * 1.4);
          } else if (shape === "wave") {
            field =
              0.48 +
              0.32 * Math.sin(nx * 7 + t) +
              0.2 * Math.cos(ny * 6 - t * 0.8);
          } else {
            field = 0.45 + 0.35 * Math.sin(nx * 12 + t) * Math.cos(ny * 12 - t);
          }

          // Cursor ripple boost
          let cursorBoost = 0;
          if (interactive && pointerActive) {
            const dx = px - smoothPointerX;
            const dy = py - smoothPointerY;
            const distSq = dx * dx + dy * dy;
            cursorBoost = Math.exp(-distSq / 18000) * 0.35;
          }

          const intensity = Math.max(
            0,
            Math.min(1, (field + cursorBoost) * clampedDensity),
          );

          // Skip near-empty sparse upper sky cells so foreground hero typography stays crisp
          const threshold = 1 - clampedDensity * 0.92;
          if (intensity < Math.max(0.08, threshold * 0.45)) continue;

          const charIndex = Math.min(
            ramp.length - 1,
            Math.max(0, Math.floor(intensity * (ramp.length - 1))),
          );
          const ch = ramp[charIndex];
          if (!ch || ch === " ") continue;

          // Color blend: deep cobalt core (#1e3fd8) + icy/cyan highlights along crest
          const paletteT = Math.max(
            0,
            Math.min(1, 1 - intensity * 0.85 + 0.15 * Math.sin(nx * 3.1 + t * 0.7)),
          );
          const rgb = samplePalette(palette, paletteT);

          // Darken very light color stops slightly on bright backgrounds so glyphs remain legible
          const luminance = (rgb.r * 0.299 + rgb.g * 0.587 + rgb.b * 0.114) / 255;
          const r = luminance > 0.9 ? Math.round(rgb.r * 0.68) : rgb.r;
          const g = luminance > 0.9 ? Math.round(rgb.g * 0.76) : rgb.g;
          const b = luminance > 0.9 ? Math.round(rgb.b * 0.96) : rgb.b;

          // Keep central hero headline area subtle while letting horizon/lower bands shine
          const centerClear =
            shape === "horizon"
              ? 1 - 0.55 * Math.exp(-Math.pow((nx - 0.5) * 3.0, 2) - Math.pow((ny - 0.38) * 3.6, 2))
              : 1;

          const alpha = Math.max(0.14, Math.min(0.88, (0.25 + intensity * 0.7) * centerClear));

          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
          ctx.fillText(ch, px, py);
        }
      }

      if (!prefersReducedMotion) {
        rafId = requestAnimationFrame(draw);
      }
    };

    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      if (interactive) {
        eventHost.removeEventListener("pointermove", onPointerMove);
        eventHost.removeEventListener("pointerleave", onPointerLeave);
      }
    };
  }, [colorsKey, shape, characters, cellSize, density, speed, interactive]);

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
