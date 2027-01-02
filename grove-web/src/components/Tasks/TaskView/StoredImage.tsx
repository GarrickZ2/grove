import { useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { useChatImageUrl } from "../../../hooks/useChatImageUrl";

/** An image of the conversation, from its data or from the server's file. */
export function StoredImage({ data, mimeType, src, onOpen, fallback, ...rest }: {
  data?: string;
  mimeType: string;
  src?: string;
  onOpen?: (url: string) => void;
  /** Shown when the image is gone. */
  fallback: ReactNode;
} & Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onClick">) {
  const { url, error } = useChatImageUrl({ data, mimeType, src });
  const [broken, setBroken] = useState<string | null>(null);
  if (error || (url && broken === url)) return <>{fallback}</>;
  // Keep some room, so the page moves less when the image arrives.
  if (!url) return <span className="inline-block h-24 w-32 rounded-lg bg-[var(--color-bg-secondary)]" aria-busy="true" />;
  return <img {...rest} src={url} onClick={() => onOpen?.(url)} onError={() => setBroken(url)} />;
}
