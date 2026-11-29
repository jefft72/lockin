import AppKit
import NotchCore

/// Owns the panel and everything that changes it: the server's messages, the
/// pointer, the clock and the screen.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private let client: ServerClient
    private let panel = NotchPanel()
    private let view: NotchView
    private var state = NotchState()
    private var latch = AlertLatch()
    private var metrics = NotchMetrics.virtual(menuBarHeight: 24)
    private var lastMode: Mode?

    private var ticker: Timer?
    private var hoverTask: Task<Void, Never>?
    private var musicTask: Task<Void, Never>?

    /// The pointer has to rest on the notch this long before the panel opens,
    /// so sweeping across the menu bar does not set it off.
    private static let openDelay = Duration.milliseconds(70)
    private static let closeDelay = Duration.milliseconds(220)
    private static let tickInterval: TimeInterval = 0.2
    private static let musicInterval = Duration.seconds(2)
    private static let animation: TimeInterval = 0.2

    init(port: Int) {
        client = ServerClient(port: port)
        view = NotchView(scene: Scene.make(state: NotchState(), now: 0), metrics: metrics)
        super.init()
    }

    private var now: Double { Date().timeIntervalSince1970 * 1000 }

    private var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        retireOlderCopies()

        panel.contentView = view
        view.onPointer = { [weak self] inside in self?.pointer(inside: inside) }
        view.onPress = { [weak self] button in self?.press(button) }
        NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.refresh() }
        }
        refresh()

        Task {
            await client.follow { [weak self] message in self?.receive(message) }
            // The server is gone, and this app is nothing without it.
            print("server gone, quitting")
            NSApp.terminate(nil)
        }
    }

    /// `study` starts a fresh copy whenever it starts a server, so the newest
    /// one is always the right one. Older copies are asked to leave.
    private func retireOlderCopies() {
        guard let identifier = Bundle.main.bundleIdentifier else { return }
        for other in NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
        where other != NSRunningApplication.current {
            print("replacing older copy \(other.processIdentifier)")
            if !other.terminate() { other.forceTerminate() }
        }
    }

    // MARK: Inputs

    private func receive(_ message: ServerMessage) {
        guard case .status(let rev, let pages, let status) = message else { return }
        latch.observe(status, now: now)
        state.status = status
        state.pages = pages
        print("status rev \(rev), pages \(pages), \(describe(status))")
        refresh()
    }

    private func describe(_ status: Status?) -> String {
        guard let status else { return "nothing yet" }
        return "\(status.phase.rawValue) \(clockText(status.seconds(at: now)))"
            + (status.isRunning ? " running" : status.isPaused ? " paused" : " idle")
    }

    private func pointer(inside: Bool) {
        hoverTask?.cancel()
        if inside, latch.alert != nil {
            // Seen. The panel is already open, so it simply stops shouting.
            latch.acknowledge()
            state.hovering = true
            refresh()
            return
        }
        hoverTask = Task {
            try? await Task.sleep(for: inside ? Self.openDelay : Self.closeDelay)
            guard !Task.isCancelled else { return }
            state.hovering = inside
            if !inside { latch.acknowledge() }
            refresh()
        }
    }

    private func press(_ button: ButtonID) {
        switch button {
        case .timer:
            switch view.scene.action {
            case .open: NSWorkspace.shared.open(client.base)
            case .start: Task { await client.timer("start") }
            case .pause: Task { await client.timer("pause") }
            }
        case .previous: music("previous")
        case .playPause: music("playpause")
        case .next: music("next")
        }
    }

    private func music(_ command: String) {
        Task {
            guard let playing = await client.music(command) else { return }
            show(playing)
        }
    }

    private func show(_ playing: NowPlaying) {
        state.music = playing
        state.musicAt = now
        refresh()
    }

    // MARK: Output

    /// Works out what to show from everything known, and makes it so.
    private func refresh() {
        latch.tick(now: now)
        if state.alert == nil, let alert = latch.alert {
            print("time is up: \(alert.title)")
        }
        state.alert = latch.alert

        let screen = notchScreen()
        metrics = Self.metrics(of: screen)
        let scene = Scene.make(state: state, now: now, reduceMotion: reduceMotion)
        view.metrics = metrics
        view.scene = scene
        if scene.mode != lastMode {
            print("mode \(scene.mode)")
            lastMode = scene.mode
        }

        place(scene, on: screen)
        keepTime(scene)
        followMusic(scene)
    }

    private func place(_ scene: Scene, on screen: NSScreen?) {
        guard let screen else { return }
        // With no real notch to hide behind, an idle window would be a black
        // tab in the middle of the menu bar. Take it away entirely instead.
        if scene.mode == .hidden, !metrics.hasNotch {
            panel.orderOut(nil)
            return
        }
        let size = Layout.size(for: scene, metrics: metrics)
        let frame = Layout.frame(size: size, screen: screen.frame)
        if !panel.isVisible {
            panel.setFrame(frame, display: true)
            panel.orderFrontRegardless()
        } else if panel.frame != frame {
            if reduceMotion {
                panel.setFrame(frame, display: true)
            } else {
                NSAnimationContext.runAnimationGroup { context in
                    context.duration = Self.animation
                    context.timingFunction = CAMediaTimingFunction(name: .easeOut)
                    panel.animator().setFrame(frame, display: true)
                }
            }
        }
    }

    /// Runs the clock only while there is something on show that moves.
    private func keepTime(_ scene: Scene) {
        let moving =
            state.status?.isRunning == true || scene.mode == .expanded || state.alert != nil
        if moving, ticker == nil {
            ticker = Timer.scheduledTimer(withTimeInterval: Self.tickInterval, repeats: true) {
                [weak self] _ in
                MainActor.assumeIsolated { self?.refresh() }
            }
            ticker?.tolerance = 0.03
        } else if !moving {
            ticker?.invalidate()
            ticker = nil
        }
    }

    /// Asks what is playing only while the panel is open to show it.
    private func followMusic(_ scene: Scene) {
        if scene.mode == .expanded, musicTask == nil {
            musicTask = Task {
                while !Task.isCancelled {
                    if let playing = await client.nowPlaying(), !Task.isCancelled {
                        show(playing)
                    }
                    try? await Task.sleep(for: Self.musicInterval)
                }
            }
        } else if scene.mode != .expanded {
            musicTask?.cancel()
            musicTask = nil
        }
    }

    // MARK: Screen

    /// The screen with a notch if there is one, otherwise the main screen.
    private func notchScreen() -> NSScreen? {
        NSScreen.screens.first { $0.safeAreaInsets.top > 0 } ?? NSScreen.main
            ?? NSScreen.screens.first
    }

    private static func metrics(of screen: NSScreen?) -> NotchMetrics {
        guard let screen else { return .virtual(menuBarHeight: 24) }
        let height = screen.safeAreaInsets.top
        guard height > 0, let left = screen.auxiliaryTopLeftArea,
            let right = screen.auxiliaryTopRightArea
        else {
            return .virtual(menuBarHeight: screen.frame.maxY - screen.visibleFrame.maxY)
        }
        // The notch is whatever the usable strips either side leave uncovered.
        let width = screen.frame.width - left.width - right.width
        return NotchMetrics(width: width, height: height, hasNotch: true)
    }
}
