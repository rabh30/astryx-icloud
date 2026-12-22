import { useEffect, useState } from "react";
import { thumbFor } from "../lib/thumbs";

/** A single photo preview that fades in once it arrives. */
export function Thumb({ id, className }: { id: string | null | undefined; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (!id) return;
    return thumbFor(id, setSrc);
  }, [id]);
  return <div className={className}>{src && <img src={src} alt="" draggable={false} />}</div>;
}
