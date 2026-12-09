// Copy and save for an image shown in the lightbox. The webview's own image
// menu does nothing in the desktop app, and copying an SVG gives apps nothing
// they can paste, so images go to the clipboard as PNG.

export type ImageSource = { url: string } | { svg: string };

const withXmlns = (svg: string) =>
  /<svg[^>]*\sxmlns=/.test(svg) ? svg : svg.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');

/** The image as it is: the file behind the URL, or the diagram's markup. */
export async function imageBlob(source: ImageSource): Promise<Blob> {
  if ("svg" in source) return new Blob([withXmlns(source.svg)], { type: "image/svg+xml" });
  const response = await fetch(source.url);
  if (!response.ok) throw new Error(`Could not load the image (${response.status})`);
  return response.blob();
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read the image"));
    img.src = url;
  });
}

/**
 * A PNG of the image. A raster keeps its own pixels; an SVG is drawn at twice
 * the size it is shown (`shown`), so it stays sharp where it is pasted.
 */
export async function pngBlob(blob: Blob, shown?: { width: number; height: number }): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const isSvg = blob.type.includes("svg");
  const url = URL.createObjectURL(isSvg && blob.type !== "image/svg+xml" ? new Blob([blob], { type: "image/svg+xml" }) : blob);
  try {
    const img = await loadImage(url);
    const scale = Math.max(2, window.devicePixelRatio || 1);
    const width = Math.round(isSvg && shown?.width ? shown.width * scale : img.naturalWidth || (shown?.width ?? 0) * scale);
    const height = Math.round(isSvg && shown?.height ? shown.height * scale : img.naturalHeight || (shown?.height ?? 0) * scale);
    if (!width || !height) throw new Error("The image has no size");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not draw the image");
    context.drawImage(img, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("Could not make a PNG"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Put the image on the clipboard as PNG. Call it from the click itself. */
export async function copyImage(source: ImageSource, shown?: { width: number; height: number }): Promise<void> {
  // The promise goes in at once: Safari only allows a write started by the click.
  const png = imageBlob(source).then((blob) => pngBlob(blob, shown));
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

/** A file name for the image: the URL's own, or one for a diagram. */
export function imageFileName(source: ImageSource, blob: Blob): string {
  if ("url" in source && !source.url.startsWith("data:") && !source.url.startsWith("blob:")) {
    try {
      const url = new URL(source.url, window.location.origin);
      // File routes carry the file in `?path=`; others end in it.
      const last = (url.searchParams.get("path") ?? url.pathname).split("/").filter(Boolean).pop();
      if (last && /\.\w+$/.test(last)) return decodeURIComponent(last);
    } catch {
      // A name made from the type below.
    }
  }
  const ext = blob.type.includes("svg") ? "svg" : blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
  return `image.${ext}`;
}
