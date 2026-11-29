import AppKit
import NotchCore

/// Draws every state the notch can be in to PNG files, on a grey desktop with
/// the notch itself painted in. A development aid for looking at the drawing
/// without having to get a real timer into each state.
@MainActor
func renderSnapshots(to directory: String) -> Bool {
    let metrics = NotchMetrics(width: 220, height: 38, hasNotch: true)
    let now = 1_800_000_000_000.0
    let minute = 60_000.0

    func status(_ phase: Phase, _ total: Double, _ clock: Clock, ends: [Double] = []) -> Status {
        Status(
            phase: phase, totalMs: total, clock: clock, stretchEnds: ends.map { $0 * minute },
            todayMs: 100 * minute, todaySessions: 3, streakDays: 7, goalMs: 300 * minute,
            pauseWhenAway: true)
    }
    let quarters = [6.25, 12.5, 18.75, 25]
    let focus = status(
        .focus, 25 * minute, .running(deadline: now + 14 * minute + 13_000), ends: quarters)
    let paused = status(.focus, 25 * minute, .paused(remainingMs: 8 * minute), ends: quarters)
    let stopwatch = status(
        .stopwatch, 180 * minute, .running(deadline: now + 68 * minute),
        ends: [25, 50, 90, 180])
    let track = Track(
        name: "Midnight City (Eric Prydz Private Remix)", artist: "M83", durationMs: 240_000,
        positionMs: 96_000, artworkUrl: "https://example.invalid/cover")
    // A stand-in cover, so no snapshot depends on the network.
    let cover = NSImage(size: NSSize(width: 72, height: 72), flipped: false) { rect in
        NSGradient(colors: [.systemPink, .systemIndigo, .systemTeal])?.draw(in: rect, angle: 45)
        return true
    }

    func state(_ configure: (inout NotchState) -> Void) -> NotchState {
        var state = NotchState()
        state.pages = 1
        state.musicAt = now
        configure(&state)
        return state
    }
    let alert = Alert(phase: .focus, deadline: now, firedAt: now)
    let cases: [(String, NotchState)] = [
        ("01-idle", state { $0.status = status(.focus, 25 * minute, .idle, ends: quarters) }),
        ("02-running", state { $0.status = focus }),
        ("03-paused", state { $0.status = paused }),
        ("04-stopwatch", state { $0.status = stopwatch }),
        (
            "05-hover",
            state {
                $0.status = focus
                $0.hovering = true
            }
        ),
        (
            "06-hover-music",
            state {
                $0.status = focus
                $0.hovering = true
                $0.music = .playing(track)
            }
        ),
        (
            "07-hover-paused",
            state {
                $0.status = paused
                $0.hovering = true
                $0.music = .paused(track)
            }
        ),
        (
            "08-time-up",
            state {
                $0.status = status(.break, 5 * minute, .idle)
                $0.alert = alert
                $0.music = .playing(track)
            }
        ),
        (
            "09-no-page",
            state {
                $0.status = focus
                $0.pages = 0
                $0.hovering = true
            }
        ),
        (
            "10-nothing-yet",
            state {
                $0.pages = 0
                $0.hovering = true
            }
        ),
    ]

    let scale: CGFloat = 2
    let canvasWidth: CGFloat = 480
    do {
        try FileManager.default.createDirectory(
            atPath: directory, withIntermediateDirectories: true)
        for (name, state) in cases {
            let scene = Scene.make(state: state, now: now, reduceMotion: true)
            let size = Layout.size(for: scene, metrics: metrics)
            let view = NotchView(scene: scene, metrics: metrics)
            view.frame = NSRect(origin: .zero, size: size)
            view.artwork = cover

            let canvasSize = CGSize(width: canvasWidth, height: size.height + 24)
            guard let canvas = bitmap(canvasSize, scale),
                let context = NSGraphicsContext(bitmapImageRep: canvas)
            else { return false }

            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = context
            NSColor(white: 0.6, alpha: 1).setFill()
            NSRect(origin: .zero, size: canvasSize).fill()

            // Hang the view from the top centre of the canvas and draw it the
            // way a window would: top-left origin, onto whatever is behind it.
            let cg = context.cgContext
            cg.saveGState()
            cg.translateBy(x: (canvasWidth - size.width) / 2, y: canvasSize.height)
            cg.scaleBy(x: 1, y: -1)
            NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: true)
            view.draw(view.bounds)
            cg.restoreGState()
            NSGraphicsContext.current = context

            // The hardware: whatever is drawn behind the notch is never seen.
            NSColor.black.setFill()
            NSBezierPath(
                roundedRect: NSRect(
                    x: (canvasWidth - metrics.width) / 2,
                    y: canvasSize.height - metrics.height,
                    width: metrics.width, height: metrics.height + 10),
                xRadius: 9, yRadius: 9
            ).fill()
            NSGraphicsContext.restoreGraphicsState()

            guard let png = canvas.representation(using: .png, properties: [:]) else {
                return false
            }
            try png.write(to: URL(fileURLWithPath: directory).appending(path: "\(name).png"))
        }
        return true
    } catch {
        print("snapshot failed: \(error)")
        return false
    }
}

private func bitmap(_ size: CGSize, _ scale: CGFloat) -> NSBitmapImageRep? {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale),
        pixelsHigh: Int(size.height * scale), bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0,
        bitsPerPixel: 0)
    rep?.size = size
    return rep
}
