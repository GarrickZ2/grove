import { RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { HeatmapCell, HeatmapDayCell } from "../../api/statistics";
import { formatNumber } from "../../components/Stats/formatters";
import { Button, Card, Segmented } from "../ui";
import { buildHeat, heatColor, heatRowName, hourSpan, shadeHex, type HeatModel } from "./statisticsView";

const pad = (n: number) => String(n).padStart(2, "0");
const turnsText = (n: number) => `${formatNumber(n)} ${n === 1 ? "turn" : "turns"}`;
const HOUR_TICKS = [0, 3, 6, 9, 12, 15, 18, 21];

type View = "2d" | "3d";
const VIEW_KEY = "grove:statistics:heatmap-view";

function storedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "3d" ? "3d" : "2d";
  } catch {
    return "2d";
  }
}

interface Spot {
  row: number;
  hour: number;
}

interface HeatmapCardProps {
  cells: HeatmapCell[];
  days: HeatmapDayCell[];
  /** The window the data covers; a week or less is drawn date by date. */
  window?: { from: number; to: number };
  dark: boolean;
}

/** Turns by day and hour (local time): a flat grid or 3D bars the user can turn. */
export function HeatmapCard({ cells, days, window, dark }: HeatmapCardProps) {
  const model = useMemo(() => buildHeat(cells, days, window), [cells, days, window]);
  const [view, setView] = useState<View>(storedView);
  const [hover, setHover] = useState<Spot | null>(null);
  const [camera, setCamera] = useState(DEFAULT_CAMERA);
  const peak = model.peak;
  const live = hover && model.rows[hover.row]?.cells[hover.hour] != null ? hover : null;
  // Any activity starts a step in from "less", so one turn never looks like an empty hour.
  const color = (turns: number) => heatColor(turns > 0 ? 0.14 + (0.86 * turns) / model.scale : 0, dark);
  const summary = peak
    ? `${turnsText(model.total)}; busiest ${heatRowName(model.rows[peak.row])} ${hourSpan(peak.hour)} with ${turnsText(peak.turns)}`
    : "No turns in this range";
  const moved = camera.angle !== DEFAULT_CAMERA.angle || camera.elev !== DEFAULT_CAMERA.elev;

  const pickView = (next: View) => {
    setView(next);
    setHover(null);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Private mode: the choice lasts for this page only.
    }
  };

  return (
    <Card
      className="ostat-heat-card oui-rise"
      style={{ animationDelay: "200ms" }}
      aria-label="Activity by day and hour"
      title="When agents work"
      actions={(
        <>
          {view === "3d" && moved ? (
            <Button variant="ghost" size="sm" onClick={() => setCamera(DEFAULT_CAMERA)}>
              <RotateCcw />
              Reset
            </Button>
          ) : null}
          <Segmented
            size="sm"
            ariaLabel="Heatmap view"
            value={view}
            onChange={pickView}
            options={[{ value: "2d", label: "2D" }, { value: "3d", label: "3D" }]}
          />
        </>
      )}
    >
      {view === "3d" ? (
        <Heat3D model={model} color={color} hover={live} onHover={setHover} camera={camera} onCamera={setCamera} summary={summary} />
      ) : (
        <Heat2D model={model} color={color} hover={live} onHover={setHover} summary={summary} />
      )}
      <div className="ostat-heat-foot">
        <span className="ostat-heat-peak">
          {live ? (
            <><b>{heatRowName(model.rows[live.row])} {hourSpan(live.hour)}</b> · {turnsText(model.rows[live.row].cells[live.hour] ?? 0)}</>
          ) : peak ? (
            <>Busiest <b>{heatRowName(model.rows[peak.row])} {hourSpan(peak.hour)}</b> · {turnsText(peak.turns)}</>
          ) : "No turns in this range"}
        </span>
        <span className="ostat-ramp" aria-hidden="true" title={`Deepest at ${turnsText(model.scale)} in an hour`}>
          Less
          <i className="ostat-ramp-bar" style={{ background: `linear-gradient(90deg, ${color(0)}, ${color(model.scale / 2)}, ${color(model.scale)})` }} />
          More
        </span>
      </div>
    </Card>
  );
}

interface ViewProps {
  model: HeatModel;
  color: (turns: number) => string;
  hover: Spot | null;
  onHover: (spot: Spot | null) => void;
  summary: string;
}

function Heat2D({ model, color, hover, onHover, summary }: ViewProps) {
  const { rows } = model;
  return (
    <div className={`ostat-heat${rows[0]?.sub ? " is-dates" : ""}`} role="img" aria-label={summary} onPointerLeave={() => onHover(null)}>
      {rows.map((row, r) => (
        <div key={`${row.name}-${row.sub}`} className="ostat-heat-row">
          <span className={`ostat-heat-label${hover?.row === r ? " is-on" : ""}`} aria-hidden="true">
            <b>{row.name}</b>{row.sub ? <span>{row.sub}</span> : null}<em>{formatNumber(row.total)}</em>
          </span>
          {row.cells.map((turns, hour) => {
            if (turns == null) return <span key={hour} className="ostat-cell is-out" />;
            const on = hover?.row === r && hover.hour === hour;
            const dim = hover != null && !on && hover.row !== r && hover.hour !== hour;
            return (
              <span
                key={hour}
                className={`ostat-cell${turns ? "" : " is-empty"}${on ? " is-hover" : ""}${dim ? " is-dim" : ""}`}
                style={{ animationDelay: `${hour * 10 + r * 18}ms`, background: turns ? color(turns) : undefined }}
                onPointerEnter={() => onHover({ row: r, hour })}
              >
                {on ? (
                  <span className={`ostat-ctip${r < 2 ? " is-below" : ""}${hour < 3 ? " is-start" : hour > 20 ? " is-end" : ""}`}>
                    <b>{heatRowName(row)} · {hourSpan(hour)}</b> {turnsText(turns)}
                  </span>
                ) : null}
              </span>
            );
          })}
        </div>
      ))}
      <div className="ostat-heat-row ostat-heat-hours" aria-hidden="true">
        <span />
        {HOUR_TICKS.map((hour) => <span key={hour} className={hover && hover.hour >= hour && hover.hour < hour + 3 ? "is-on" : undefined}>{pad(hour)}</span>)}
      </div>
    </div>
  );
}

// ── 3D ──────────────────────────────────────────────────────────────────

interface Camera {
  /** Turn around the vertical axis, degrees. */
  angle: number;
  /** Tilt above the floor, degrees. */
  elev: number;
}

const DEFAULT_CAMERA: Camera = { angle: 8, elev: 28 };
const ELEV_MIN = 18;
const ELEV_MAX = 68;
/**
 * Turning is held to ±45°: beyond it the row edge leaves the floor's left side and the labels would lie across the
 * bars. Tilt still goes from nearly flat to nearly overhead.
 */
const ANGLE_MAX = 45;
const clampAngle = (angle: number) => Math.max(-ANGLE_MAX, Math.min(ANGLE_MAX, angle));
/** Screen pixels kept clear around the drawing: above for the peak's number, below for hour marks. */
const EDGE = 8;
const PEAK_ROOM = 20;
const HOUR_ROOM = 16;
/** Rough text metrics for laying out labels before they render. */
const CHAR_PX = 6.3;
const LINE_PX = 12;
/** Floor cell size and the tallest bar, in viewBox units. */
const CELL = 15;
/** A row is a little deeper than an hour is wide, to give row labels room. */
const ROW = 1.25;
const BAR_MAX = 60;
const INSET = 0.13;

interface Camera3DProps extends ViewProps {
  camera: Camera;
  onCamera: (camera: Camera) => void;
}

function Heat3D({ model, color, hover, onHover, camera, onCamera, summary }: Camera3DProps) {
  const drag = useRef<{ x: number; y: number; from: Camera } | null>(null);
  const [held, setHeld] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const dragging = held != null;

  // The element's size in pixels: the frame takes its shape, and text keeps its on-page size.
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const node = svg.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const { rows, scale } = model;
  const R = rows.length;

  const th = (camera.angle * Math.PI) / 180;
  const ph = (camera.elev * Math.PI) / 180;
  const sn = Math.sin(th), cs = Math.cos(th), sp = Math.sin(ph), cp = Math.cos(ph);
  const cx = 0, cy = 0;
  const U = (x: number, y: number) => (x - 12) * cs - (y - R / 2) * ROW * sn;
  const V = (x: number, y: number) => (x - 12) * sn + (y - R / 2) * ROW * cs;
  const P = (x: number, y: number, z: number): [number, number] => [cx + U(x, y) * CELL, cy + V(x, y) * CELL * sp - z * cp];
  const pts = (list: [number, number][]) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const height = (turns: number) => (turns ? 6 + (BAR_MAX * Math.min(turns, scale)) / scale : 1.5);

  // Far to near, so nearer bars paint over farther ones.
  const bars = rows
    .flatMap((row, r) => row.cells.map((turns, hour) => ({ r, hour, turns })))
    .filter((cell): cell is { r: number; hour: number; turns: number } => cell.turns != null)
    .map((cell) => ({ ...cell, depth: V(cell.hour + 0.5, cell.r + 0.5) }))
    .sort((a, b) => a.depth - b.depth);

  // Labels follow the camera: rows on the edge facing the screen's left, hours on the edge nearest the viewer.
  const sideX = U(-0.7, R / 2) < U(24.7, R / 2) ? -0.7 : 24.7;
  const anchor = U(sideX, R / 2) < 0 ? "end" : "start";
  const frontY = V(12, -0.9) > V(12, R + 0.9) ? -0.9 : R + 0.9;
  const ticks = hover && !HOUR_TICKS.includes(hover.hour)
    ? [...HOUR_TICKS.filter((tick) => Math.abs(tick - hover.hour) > 1), hover.hour]
    : HOUR_TICKS;
  const labelPx = rows.map((row) => (row.name.length + (row.sub ? row.sub.length + 1 : 0) + String(row.total).length + 1) * CHAR_PX + 10);

  // Fit the frame to everything drawn as seen now: the floor, its tallest bar and the labels, whose size is in
  // screen pixels. The frame takes the element's own shape, so nothing is letterboxed. It is held while dragging
  // so bars don't rescale under the pointer.
  const tallest = height(model.peak?.turns ?? 0);
  const floor = [P(0, 0, 0), P(24, 0, 0), P(24, R, 0), P(0, R, 0), P(0, 0, tallest), P(24, 0, tallest), P(24, R, tallest), P(0, R, tallest)];
  const rowAnchors = rows.map((_, r) => P(sideX, r + 0.5, 0));
  // Each label stays beside its own row. When rows sit closer on screen than a line of text, every second (or
  // third…) label is shown instead, always counting back from the last row and always keeping the hovered one.
  const rowGap = R > 1 ? Math.abs(rowAnchors[1][1] - rowAnchors[0][1]) : Infinity;
  // With three rows or fewer every label stays, stacked a line apart instead: the shift is at most two lines.
  const FEW_ROWS = 3;
  const stackLabels = (line: number) => {
    const at = rowAnchors.map(([x, y]) => [x, y] as [number, number]);
    if (R > FEW_ROWS) return at;
    [...at.keys()]
      .sort((a, b) => at[a][1] - at[b][1])
      .forEach((r, i, order) => {
        if (i === 0) return;
        const above = at[order[i - 1]][1];
        if (at[r][1] - above < line) at[r] = [at[r][0], above + line];
      });
    return at;
  };
  const shownRows = (line: number, withHover: boolean) => {
    const step = R <= FEW_ROWS ? 1 : Math.max(1, Math.ceil(line / rowGap));
    return rows.map((_, r) => (R - 1 - r) % step === 0 || (withHover && hover?.row === r));
  };
  const hourAnchors = HOUR_TICKS.map((hour) => P(hour + 0.5, frontY, 0));
  const W = size.w || 600, H = size.h || 300;
  let k = 1;
  let box = { x: 0, y: 0, w: W, h: H };
  for (let pass = 0; pass < 4; pass += 1) {
    const xs = floor.map(([x]) => x), ys = floor.map(([, y]) => y);
    let minX = Math.min(...xs), maxX = Math.max(...xs);
    let minY = Math.min(...ys) - PEAK_ROOM / k, maxY = Math.max(...ys);
    // The hovered row's label is left out of the fit, so hovering never rescales the drawing.
    const shown = shownRows(LINE_PX / k, false);
    stackLabels(LINE_PX / k).forEach(([x, y], r) => {
      if (!shown[r]) return;
      const w = labelPx[r] / k;
      minX = Math.min(minX, anchor === "end" ? x - w : x);
      maxX = Math.max(maxX, anchor === "end" ? x : x + w);
      minY = Math.min(minY, y - LINE_PX / 2 / k);
      maxY = Math.max(maxY, y + LINE_PX / 2 / k);
    });
    hourAnchors.forEach(([x, y]) => {
      minX = Math.min(minX, x - 10 / k);
      maxX = Math.max(maxX, x + 10 / k);
      maxY = Math.max(maxY, y + HOUR_ROOM / 2 / k);
    });
    k = Math.min((W - 2 * EDGE) / (maxX - minX), (H - 2 * EDGE) / (maxY - minY));
    box = { x: (minX + maxX) / 2 - W / k / 2, y: (minY + maxY) / 2 - H / k / 2, w: W / k, h: H / k };
  }
  const view = held ?? box;
  const u = view.w / W;

  const line = LINE_PX * u;
  // The hovered row's label always shows; a neighbour it would sit on steps aside while it does.
  const labelAt = stackLabels(line);
  const shown = shownRows(line, true).map((on, r) =>
    on && (hover == null || r === hover.row || Math.abs(labelAt[r][1] - labelAt[hover.row][1]) >= line));
  // Anything else that would run into a shown row label gives way to it.
  const clearOfLabels = (px: number, py: number, half: number) =>
    labelAt.every(([x, y], r) => {
      if (!shown[r]) return true;
      const w = labelPx[r] * u;
      const left = anchor === "end" ? x - w : x, right = anchor === "end" ? x : x + w;
      return Math.abs(py - y) > line || px + half < left || px - half > right;
    });
  const clearTicks = ticks.filter((hour) => {
    const [hx, hy] = P(hour + 0.5, frontY, 0);
    return clearOfLabels(hx, hy, 18 * u);
  });

  let tip: { at: [number, number]; box: [number, number]; w: number; title: string; value: string } | null = null;
  if (hover) {
    const row = rows[hover.row];
    const turns = row.cells[hover.hour] ?? 0;
    const at = P(hover.hour + 0.5, hover.row + 0.5, height(turns));
    const title = `${heatRowName(row)} · ${hourSpan(hover.hour)}`;
    const value = `${turnsText(turns)} · ${Math.round((100 * turns) / (row.total || 1))}% of the ${row.sub ? "day" : "weekday"}`;
    const w = (Math.max(title.length, value.length) * 6.4 + 24) * u;
    tip = { at, box: [Math.max(view.x + 6 * u, Math.min(view.x + view.w - 6 * u - w, at[0] - w / 2)), Math.max(view.y + 4 * u, at[1] - 62 * u)], w, title, value };
  }
  const peakTop = !hover && model.peak ? P(model.peak.hour + 0.5, model.peak.row + 0.5, height(model.peak.turns)) : null;
  const peakAt = peakTop && clearOfLabels(peakTop[0], peakTop[1] - 8 * u, 12 * u) ? peakTop : null;

  const down = (event: PointerEvent<SVGSVGElement>) => {
    drag.current = { x: event.clientX, y: event.clientY, from: camera };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setHeld(view);
    onHover(null);
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const start = drag.current;
    if (!start) return;
    const angle = clampAngle(start.from.angle - (event.clientX - start.x) * 0.45);
    const elev = Math.max(ELEV_MIN, Math.min(ELEV_MAX, start.from.elev + (event.clientY - start.y) * 0.3));
    onCamera({ angle, elev });
  };
  const up = () => {
    drag.current = null;
    setHeld(null);
  };
  const key = (event: KeyboardEvent<SVGSVGElement>) => {
    const next =
      event.key === "ArrowLeft" ? { ...camera, angle: clampAngle(camera.angle - 15) }
      : event.key === "ArrowRight" ? { ...camera, angle: clampAngle(camera.angle + 15) }
      : event.key === "ArrowUp" ? { ...camera, elev: Math.min(ELEV_MAX, camera.elev + 6) }
      : event.key === "ArrowDown" ? { ...camera, elev: Math.max(ELEV_MIN, camera.elev - 6) }
      : null;
    if (!next) return;
    event.preventDefault();
    onCamera(next);
  };

  return (
    <svg
      ref={svg}
      style={{ "--u": u } as CSSProperties}
      className={`ostat-heat3d${dragging ? " is-dragging" : ""}`}
      viewBox={`${view.x.toFixed(1)} ${view.y.toFixed(1)} ${view.w.toFixed(1)} ${view.h.toFixed(1)}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`${summary}. Drag or use the arrow keys to turn the view.`}
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={() => { if (!drag.current) onHover(null); }}
      onDoubleClick={() => onCamera(DEFAULT_CAMERA)}
      onKeyDown={key}
    >
      {rows.map((row, r) => (
        <polygon
          key={`band-${row.name}-${row.sub}`}
          className={`ostat-3d-band${r % 2 ? " is-odd" : ""}${hover?.row === r ? " is-on" : ""}`}
          points={pts([P(0, r, 0), P(24, r, 0), P(24, r + 1, 0), P(0, r + 1, 0)])}
        />
      ))}
      {hover ? <polygon className="ostat-3d-band is-on" points={pts([P(hover.hour, 0, 0), P(hover.hour + 1, 0, 0), P(hover.hour + 1, R, 0), P(hover.hour, R, 0)])} /> : null}
      {bars.map(({ r, hour, turns }) => {
        const base = turns ? color(turns) : null;
        const z = height(turns);
        const x0 = hour + INSET, x1 = hour + 1 - INSET, y0 = r + INSET, y1 = r + 1 - INSET;
        const on = hover?.row === r && hover.hour === hour;
        const dim = hover != null && !on && hover.row !== r && hover.hour !== hour;
        const sides: { n: [number, number]; a: [number, number]; b: [number, number] }[] = [
          { n: [1, 0], a: [x1, y0], b: [x1, y1] },
          { n: [-1, 0], a: [x0, y1], b: [x0, y0] },
          { n: [0, 1], a: [x1, y1], b: [x0, y1] },
          { n: [0, -1], a: [x0, y0], b: [x1, y0] },
        ];
        return (
          <g
            key={`${r}-${hour}`}
            className={`ostat-3d-bar${turns ? "" : " is-empty"}${on ? " is-hover" : ""}${dim ? " is-dim" : ""}`}
            style={{ animationDelay: `${(r + hour) * 14}ms` }}
            onPointerEnter={() => { if (!drag.current) onHover({ row: r, hour }); }}
          >
            {sides
              .filter((side) => side.n[0] * sn + side.n[1] * cs > 0.001)
              .map((side) => {
                const lit = side.n[0] * cs - side.n[1] * sn; // light from the left
                return (
                  <polygon
                    key={`${side.n[0]}${side.n[1]}`}
                    className="ostat-3d-side"
                    points={pts([P(side.a[0], side.a[1], 0), P(side.b[0], side.b[1], 0), P(side.b[0], side.b[1], z), P(side.a[0], side.a[1], z)])}
                    fill={base ? shadeHex(base, 0.7 - 0.14 * lit) : undefined}
                  />
                );
              })}
            <polygon className="ostat-3d-top" points={pts([P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)])} fill={base ?? undefined} />
          </g>
        );
      })}
      {peakAt && model.peak ? (
        <text className="ostat-3d-peak" x={peakAt[0]} y={peakAt[1] - 8 * u} textAnchor="middle">{formatNumber(model.peak.turns)}</text>
      ) : null}
      {rows.map((row, r) => {
        if (!shown[r]) return null;
        const [x, y] = labelAt[r];
        return (
          <text key={`label-${row.name}-${row.sub}`} className={`ostat-3d-row${hover?.row === r ? " is-on" : ""}`} x={x} y={y} textAnchor={anchor} dominantBaseline="middle">
            <tspan className="ostat-3d-name">{row.name}</tspan>
            {row.sub ? <tspan dx={4 * u}>{row.sub}</tspan> : null}
            <tspan className="ostat-3d-total" dx={6 * u}>{formatNumber(row.total)}</tspan>
          </text>
        );
      })}
      {clearTicks.map((hour) => {
        const [x, y] = P(hour + 0.5, frontY, 0);
        return <text key={`hour-${hour}`} className={`ostat-3d-hour${hover?.hour === hour ? " is-on" : ""}`} x={x} y={y} textAnchor="middle" dominantBaseline="middle">{pad(hour)}</text>;
      })}
      {tip ? (
        <g className="ostat-3d-tip">
          <line x1={tip.at[0]} y1={tip.at[1] - 3 * u} x2={tip.at[0]} y2={tip.box[1] + 44 * u} strokeWidth={u} />
          <rect x={tip.box[0]} y={tip.box[1]} width={tip.w} height={44 * u} rx={8 * u} />
          <text x={tip.box[0] + 11 * u} y={tip.box[1] + 18 * u} className="is-title">{tip.title}</text>
          <text x={tip.box[0] + 11 * u} y={tip.box[1] + 35 * u}>{tip.value}</text>
        </g>
      ) : null}
    </svg>
  );
}
