import AppKit
import NotchCore

/// Draws a scene and reports the pointer. Everything is drawn by hand in one
/// view: there are a dozen elements, and this keeps every pixel and every
/// click accounted for. Coordinates run from the top left, like the page's.
final class NotchView: NSView {
    var scene: Scene {
        didSet { if scene != oldValue { needsDisplay = true } }
    }
    var metrics: NotchMetrics {
        didSet { if metrics != oldValue { needsDisplay = true } }
    }
    /// Called when the pointer enters or leaves.
    var onPointer: ((Bool) -> Void)?
    var onPress: ((ButtonID) -> Void)?

    /// Where each button was last drawn, for telling what a click landed on.
    private var buttons: [(id: ButtonID, rect: NSRect)] = []
    /// The album cover for the track on show, once it has been fetched.
    var artwork: NSImage? {
        didSet { needsDisplay = true }
    }
    private var hovered: ButtonID? {
        didSet { if hovered != oldValue { needsDisplay = true } }
    }

    init(scene: Scene, metrics: NotchMetrics) {
        self.scene = scene
        self.metrics = metrics
        super.init(frame: .zero)
        // Redraw at every size while the window animates, rather than stretch.
        layerContentsRedrawPolicy = .duringViewResize
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override var isFlipped: Bool { true }

    // MARK: Pointer

    /// The panel never becomes the key window, so without this the first
    /// click on it would be swallowed.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(
            NSTrackingArea(
                rect: .zero,
                // Always: this app is never the active one.
                options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect],
                owner: self))
    }

    override func mouseEntered(with event: NSEvent) {
        onPointer?(true)
        hovered = button(at: event)
    }

    override func mouseExited(with event: NSEvent) {
        hovered = nil
        onPointer?(false)
    }

    override func mouseMoved(with event: NSEvent) {
        hovered = button(at: event)
    }

    override func mouseDown(with event: NSEvent) {
        if let id = button(at: event) { onPress?(id) }
    }

    private func button(at event: NSEvent) -> ButtonID? {
        let point = convert(event.locationInWindow, from: nil)
        return buttons.first { $0.rect.contains(point) }?.id
    }

    // MARK: Drawing

    private struct Palette {
        let background: NSColor
        let text: NSColor
        let dim: NSColor
        let track: NSColor

        init(inverted: Bool) {
            background = inverted ? .white : .black
            text = inverted ? .black : .white
            dim = NSColor(white: inverted ? 0.4 : 0.5, alpha: 1)
            track = NSColor(white: inverted ? 0.82 : 0.2, alpha: 1)
        }
    }

    @MainActor private enum Fonts {
        /// The clock's face: the system font at its widest and heaviest, with
        /// digits that all take the same room so the time does not jitter.
        static func digits(_ size: CGFloat) -> NSFont {
            let base = NSFont.systemFont(ofSize: size, weight: .black, width: .expanded)
            let descriptor = base.fontDescriptor.addingAttributes([
                .featureSettings: [
                    [
                        NSFontDescriptor.FeatureKey.typeIdentifier: kNumberSpacingType,
                        NSFontDescriptor.FeatureKey.selectorIdentifier: kMonospacedNumbersSelector,
                    ]
                ]
            ])
            return NSFont(descriptor: descriptor, size: size) ?? base
        }

        static let label = NSFont.monospacedSystemFont(ofSize: 11, weight: .regular)
        static let ear = digits(12)
        static let time = digits(40)
        static let alert = digits(25)
    }

    private enum Align { case left, right, centre }

    override func draw(_ dirtyRect: NSRect) {
        buttons = []
        let palette = Palette(inverted: scene.inverted)

        // Square against the top of the screen, rounded where it hangs down.
        let radius: CGFloat = min(scene.mode == .expanded ? 18 : 10, bounds.height / 2)
        let shape = NSBezierPath()
        shape.move(to: NSPoint(x: bounds.minX, y: bounds.minY))
        shape.line(to: NSPoint(x: bounds.maxX, y: bounds.minY))
        shape.line(to: NSPoint(x: bounds.maxX, y: bounds.maxY - radius))
        shape.appendArc(
            from: NSPoint(x: bounds.maxX, y: bounds.maxY),
            to: NSPoint(x: bounds.maxX - radius, y: bounds.maxY), radius: radius)
        shape.line(to: NSPoint(x: bounds.minX + radius, y: bounds.maxY))
        shape.appendArc(
            from: NSPoint(x: bounds.minX, y: bounds.maxY),
            to: NSPoint(x: bounds.minX, y: bounds.maxY - radius), radius: radius)
        shape.close()
        palette.background.setFill()
        shape.fill()
        shape.addClip()

        // Everything is placed from the centre line, not from the edges, so
        // nothing moves while the window grows and shrinks around it.
        switch scene.mode {
        case .hidden: break
        case .collapsed: drawEars(palette)
        case .expanded: drawPanel(palette)
        }
    }

    /// The time on the right of the notch and the run's progress on the left.
    private func drawEars(_ palette: Palette) {
        let centreY = metrics.height / 2
        let offset = metrics.width / 2 + Layout.ear / 2
        let colour = scene.dimmed ? palette.dim : palette.text
        draw(
            scene.time, Fonts.ear, colour, x: bounds.midX + offset, centreY: centreY, align: .centre
        )
        let bar = NSRect(x: bounds.midX - offset - 19, y: centreY - 1.5, width: 38, height: 3)
        drawBar(scene.fills, in: bar, gap: 2, fill: colour, track: palette.track)
    }

    private func drawPanel(_ palette: Palette) {
        let width = Layout.panelWidth(metrics)
        let left = bounds.midX - width / 2 + Layout.padding
        let right = bounds.midX + width / 2 - Layout.padding
        let top = metrics.height

        // Either side of the notch: what is running, and how it is going.
        draw(scene.phaseLabel, Fonts.label, palette.text, x: left, centreY: top / 2, align: .left)
        draw(scene.stateLabel, Fonts.label, palette.dim, x: right, centreY: top / 2, align: .right)

        let titleY = top + Layout.titleTop + Layout.titleHeight / 2
        if let title = scene.alertTitle {
            draw(title, Fonts.alert, palette.text, x: left, centreY: titleY, align: .left)
        } else {
            let colour = scene.dimmed ? palette.dim : palette.text
            draw(scene.time, Fonts.time, colour, x: left, centreY: titleY, align: .left)
        }
        drawButton(.timer, scene.actionLabel, palette, x: right, centreY: titleY, primary: true)

        let bar = NSRect(
            x: left, y: top + Layout.barTop, width: right - left, height: Layout.barHeight)
        drawBar(scene.fills, in: bar, gap: 5, fill: palette.text, track: palette.track)

        let summaryY = top + Layout.summaryTop + Layout.lineHeight / 2
        draw(scene.summary, Fonts.label, palette.dim, x: left, centreY: summaryY, align: .left)

        if let goalFill = scene.goalFill {
            let goalBar = NSRect(
                x: left, y: top + Layout.goalBarTop, width: right - left,
                height: Layout.goalBarHeight)
            drawBar([goalFill], in: goalBar, gap: 0, fill: palette.text, track: palette.track)
        }

        guard let music = scene.music else { return }
        let musicTop = top + Layout.musicTop
        let buttonsY = musicTop + Layout.artSize / 2
        var x = right
        for (id, label) in [
            (ButtonID.next, "next"), (.playPause, music.isPlaying ? "pause" : "play"),
            (.previous, "prev"),
        ] {
            x = drawButton(id, label, palette, x: x, centreY: buttonsY, primary: false) - 14
        }

        // The cover, then the track beside it. A paused track goes grey, cover and all.
        var textLeft = left
        if music.artworkURL != nil {
            let square = NSRect(x: left, y: musicTop, width: Layout.artSize, height: Layout.artSize)
            palette.track.setFill()
            square.fill()
            artwork?.draw(
                in: square, from: .zero, operation: .sourceOver,
                fraction: music.isPlaying ? 1 : 0.45, respectFlipped: true,
                hints: [.interpolation: NSImageInterpolation.high])
            textLeft = square.maxX + 10
        }
        let nameColour = music.isPlaying ? palette.text : palette.dim
        let textWidth = x - 8 - textLeft
        drawLine(music.name, nameColour, x: textLeft, centreY: musicTop + 10, width: textWidth)
        drawLine(music.artist, palette.dim, x: textLeft, centreY: musicTop + 27, width: textWidth)

        let songBar = NSRect(
            x: left, y: top + Layout.songBarTop, width: right - left, height: Layout.songBarHeight)
        drawBar(
            [music.progress], in: songBar, gap: 0, fill: nameColour, track: palette.track)
    }

    /// Draws one line of label text, cut short with an ellipsis if it will not fit.
    private func drawLine(
        _ text: String, _ colour: NSColor, x: CGFloat, centreY: CGFloat, width: CGFloat
    ) {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byTruncatingTail
        let string = NSAttributedString(
            string: text,
            attributes: [.font: Fonts.label, .foregroundColor: colour, .paragraphStyle: paragraph])
        let height = string.size().height
        string.draw(
            with: NSRect(x: x, y: centreY - height / 2, width: max(0, width), height: height),
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
    }

    /// Draws one line of text and returns the rectangle it took.
    @discardableResult
    private func draw(
        _ text: String, _ font: NSFont, _ colour: NSColor, x: CGFloat, centreY: CGFloat,
        align: Align
    ) -> NSRect {
        let string = NSAttributedString(
            string: text, attributes: [.font: font, .foregroundColor: colour])
        let size = string.size()
        let originX =
            switch align {
            case .left: x
            case .right: x - size.width
            case .centre: x - size.width / 2
            }
        let rect = NSRect(
            x: originX, y: centreY - size.height / 2, width: size.width, height: size.height)
        string.draw(at: rect.origin)
        return rect
    }

    /// Draws a text button ending at `x` and returns where it starts.
    @discardableResult
    private func drawButton(
        _ id: ButtonID, _ label: String, _ palette: Palette, x: CGFloat, centreY: CGFloat,
        primary: Bool
    ) -> CGFloat {
        let colour = primary || hovered == id ? palette.text : palette.dim
        let font =
            primary && hovered == id
            ? NSFont.monospacedSystemFont(ofSize: 11, weight: .bold) : Fonts.label
        let rect = draw(label, font, colour, x: x, centreY: centreY, align: .right)
        // Generous, so a small word is still easy to hit.
        buttons.append((id, rect.insetBy(dx: -7, dy: -8)))
        return rect.minX
    }

    /// A row of segments, each filled from the left by its own amount.
    private func drawBar(
        _ fills: [Double], in rect: NSRect, gap: CGFloat, fill: NSColor, track: NSColor
    ) {
        guard !fills.isEmpty else { return }
        let count = CGFloat(fills.count)
        let width = (rect.width - gap * (count - 1)) / count
        for (index, amount) in fills.enumerated() {
            let segment = NSRect(
                x: rect.minX + CGFloat(index) * (width + gap), y: rect.minY,
                width: width, height: rect.height)
            track.setFill()
            segment.fill()
            fill.setFill()
            NSRect(
                x: segment.minX, y: segment.minY, width: segment.width * CGFloat(amount),
                height: segment.height
            ).fill()
        }
    }
}
