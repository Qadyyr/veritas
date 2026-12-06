// VeritasScan brand mark — the official V checkmark with its black backdrop
// removed (transparent PNG), so it sits directly on light and dark surfaces.
// The artwork is wide (V + dissolve trail at the tip): size with h-* w-auto.

import Image from "next/image";
import { cn } from "@/lib/utils";

export function LogoMark({ className }: { className?: string }) {
  return (
    <Image
      src="/brand/logo-mark.png"
      alt=""
      width={916}
      height={583}
      aria-hidden="true"
      draggable={false}
      unoptimized
      className={cn("block h-9 w-auto select-none object-contain", className)}
    />
  );
}
