import SwiftUI
import PinPlanCore

// LED loops on the plan, through the plan overlay registry (Viewer/PlanOverlay.swift): a dotted line from each looped
// spot's source pin to the spot (PinPlanCore Loops), in the spot's colour, under the devices. Same as the website's
// overlays/LoopLines.tsx. Registered once from PinPlanApp.
enum LoopOverlays {
    @MainActor static func register() {
        PlanOverlayRegistry.shared.register(PlanOverlay(id: "led-loops", zIndex: 5, content: { ctx in
            AnyView(LoopLinesLayer(ctx: ctx))
        }))
    }
}

struct LoopLinesLayer: View {
    let ctx: PlanOverlayContext

    private struct Seg { let a: CGPoint; let b: CGPoint; let color: Color }

    var body: some View {
        let model = ctx.model
        let types = model.typesById
        let markers = model.bundle.liveMarkers
        let colorOf = Dictionary(markers.map { ($0.id, types[$0.deviceTypeId]?.color ?? "#eab308") }, uniquingKeysWith: { a, _ in a })
        let segs: [Seg] = Loops.lines(markers, sheetId: ctx.sheet.id).map { l in
            Seg(a: ctx.point(l.from.x, l.from.y), b: ctx.point(l.to.x, l.to.y), color: Color(hex: colorOf[l.id] ?? "#eab308"))
        }
        Canvas { g, _ in
            for s in segs {
                var path = Path()
                path.move(to: s.a)
                path.addLine(to: s.b)
                g.stroke(path, with: .color(s.color), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, dash: [2, 6]))
            }
        }
        .allowsHitTesting(false)
    }
}
