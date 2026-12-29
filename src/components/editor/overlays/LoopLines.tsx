"use client";
// LED loops on the plan: a line from each looped spot's source pin to the spot (src/lib/loops.ts). Drawn under the
// devices, in the spot's colour, a constant width on screen. iOS: LoopLinesOverlay.
import { Line } from "react-konva";
import { loopLines } from "@/lib/loops";
import { registerPlanOverlay } from "@/lib/planOverlays";
import { useEditor } from "@/lib/store";
import type { Sheet } from "@/lib/types";

function LoopLines({ sheet }: { sheet: Sheet }) {
  const markers = useEditor((s) => s.markers);
  const catalog = useEditor((s) => s.catalog);
  const lines = loopLines(markers, sheet.id);
  if (!lines.length) return null;
  const colorOf = (id: string) => {
    const m = markers.find((p) => p.id === id);
    return catalog.find((d) => d.id === m?.deviceTypeId)?.color ?? "#eab308";
  };
  return (
    <>
      {lines.map((l) => (
        <Line
          key={l.id}
          points={[l.points[0] * sheet.width, l.points[1] * sheet.height, l.points[2] * sheet.width, l.points[3] * sheet.height]}
          stroke={colorOf(l.id)}
          strokeWidth={2.5}
          strokeScaleEnabled={false}
          dash={[2, 5]}
          lineCap="round"
          perfectDrawEnabled={false}
        />
      ))}
    </>
  );
}

registerPlanOverlay({ id: "led-loops", order: 90, konva: (ctx) => <LoopLines sheet={ctx.sheet} /> });
