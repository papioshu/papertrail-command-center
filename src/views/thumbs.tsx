import { useEffect, useRef, useState } from "react";

export const fmtBytes = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);

// Small thumbnails (max 240 px, WebP) cached by key; the full image is decoded once, drawn small, then dropped.
const thumbs = new Map<string, string>();
export async function shrink(key: string, load: () => Promise<string>, max = 240): Promise<string> {
  const hit = thumbs.get(key);
  if (hit) return hit;
  const src = await load();
  const out = /^data:image\/svg/.test(src) ? src : await new Promise<string>((ok) => {
    const im = new Image();
    im.onload = () => {
      const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
      const cv = document.createElement("canvas");
      cv.width = Math.max(1, Math.round(im.naturalWidth * k)); cv.height = Math.max(1, Math.round(im.naturalHeight * k));
      cv.getContext("2d")?.drawImage(im, 0, 0, cv.width, cv.height);
      ok(cv.toDataURL("image/webp", 0.82));
    };
    im.onerror = () => ok("");
    im.src = src;
  });
  if (thumbs.size > 400) thumbs.delete(thumbs.keys().next().value as string);
  if (out) thumbs.set(key, out);
  return out;
}

/** A thumbnail that loads only once it scrolls into view. */
export function LazyThumb({ k, load, alt, h = 130 }: { k: string; load: () => Promise<string>; alt: string; h?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(thumbs.get(k) ?? null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (src || !ref.current) return;
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting)) return;
      io.disconnect();
      shrink(k, load).then((s) => (s ? setSrc(s) : setErr("no preview")), (e) => setErr(String(e)));
    }, { rootMargin: "200px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={ref} className="asset-thumb" style={{ height: h }}>
      {src ? <img src={src} alt={alt} /> : <span className="dim small">{err || "…"}</span>}
    </div>
  );
}

