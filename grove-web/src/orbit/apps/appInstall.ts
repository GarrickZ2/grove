import type { GroveApp } from "../../api/apps";
import { getMachineApiBase } from "../../api/client";
import { invoke } from "@tauri-apps/api/core";
import { invokeQuiet } from "../../utils/tauriShell";
import { identityHue } from "../extensions/identityHue";

const SIZES = [128, 256, 512, 1024];

/** Whether the App has an icon on this computer; null where it can't have one. */
export const appInstalled = (id: string) => invokeQuiet<boolean>("app_installed", { id });

type Look = Pick<GroveApp, "id" | "name" | "icon">;

export async function installApp({ id, name, icon }: Look): Promise<void> {
  const image = icon ? await load(icon) : null;
  const pictures = SIZES.map((size) => ({ size, png: image ? drawImage(image, size) : drawLetter(name, size) }));
  await invoke("app_install", { id, name, icon: pictures, machineBase: getMachineApiBase() });
  try { localStorage.setItem(lookKey(id), await lookOf({ id, name, icon })); } catch { /* it is only drawn again */ }
}

const lookKey = (id: string) => `grove_app_installed:${id}`;
async function lookOf({ name, icon }: Look): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([name, icon])));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Give an installed App the name and icon it has now. */
export async function updateInstalled(app: Look): Promise<void> {
  try {
    if (localStorage.getItem(lookKey(app.id)) !== await lookOf(app)) await installApp(app);
  } catch { /* the one there still opens it */ }
}

export const uninstallApp = (id: string): Promise<void> => invoke("app_uninstall", { id });

async function load(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode().catch(() => { throw new Error("The app’s icon could not be read"); });
  return image;
}

/** A canvas on the grid macOS icons are drawn to, 1024 units wide. */
function board(size: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The icon could not be drawn");
  context.scale(size / 1024, size / 1024);
  return { canvas, context };
}
const png = (canvas: HTMLCanvasElement) => canvas.toDataURL("image/png").split(",")[1];

function shade(context: CanvasRenderingContext2D, size: number) {
  context.shadowColor = "rgb(0 0 0 / 30%)";
  // Shadows ignore the scale of the canvas.
  context.shadowBlur = (20 * size) / 1024;
  context.shadowOffsetY = (10 * size) / 1024;
}

/** The App's own picture, filling a tile with round corners. PNG, base64. */
function drawImage(image: HTMLImageElement, size: number): string {
  const tile = board(size);
  tile.context.beginPath();
  tile.context.roundRect(100, 100, 824, 824, 185);
  tile.context.clip();
  // An SVG may name no size of its own.
  const [width, height] = [image.naturalWidth || 1, image.naturalHeight || 1];
  const scale = 824 / Math.min(width, height);
  tile.context.drawImage(image, 512 - (width * scale) / 2, 512 - (height * scale) / 2, width * scale, height * scale);
  const { canvas, context } = board(size);
  shade(context, size);
  context.drawImage(tile.canvas, 0, 0, 1024, 1024);
  return png(canvas);
}

/** The tile Extensions shows for one without a picture. PNG, base64. */
function drawLetter(name: string, size: number): string {
  const { canvas, context } = board(size);
  const { from, to } = identityHue(`app:${name}`);
  const fill = context.createLinearGradient(306, 100, 718, 924);
  fill.addColorStop(0, from);
  fill.addColorStop(1, to);
  context.save();
  shade(context, size);
  context.fillStyle = fill;
  context.beginPath();
  context.roundRect(100, 100, 824, 824, 185);
  context.fill();
  context.restore();
  context.fillStyle = "#fff";
  context.font = '700 440px -apple-system, "SF Pro Display", "PingFang SC", system-ui, sans-serif';
  context.textAlign = "center";
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  const box = context.measureText(letter);
  context.fillText(letter, 512, 512 + (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2);
  return png(canvas);
}
