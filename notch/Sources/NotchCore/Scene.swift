import Foundation

/// How much of itself the notch is showing.
public enum Mode: Equatable, Sendable {
    /// Nothing to see: only the notch, waiting for the pointer.
    case hidden
    /// A run is going: the time sits beside the notch.
    case collapsed
    /// The pointer is on it, or time is up: the whole panel.
    case expanded
}

public enum ButtonID: Hashable, Sendable {
    case timer
    case previous
    case playPause
    case next
}

public enum TimerAction: Equatable, Sendable {
    case start
    case pause
    /// No page is open to carry a command out, so open one.
    case open
}

public struct MusicRow: Equatable, Sendable {
    public var name: String
    public var artist: String
    public var isPlaying: Bool
    public var progress: Double
    /// Where the album cover can be fetched, when there is one.
    public var artworkURL: String?
}

/// Everything the notch knows, from which a scene is drawn.
public struct NotchState: Sendable {
    public var status: Status?
    /// Open pages that could act on a command.
    public var pages = 0
    public var music: NowPlaying?
    /// When `music` was read, for moving its progress along between reads.
    public var musicAt = 0.0
    public var alert: Alert?
    public var hovering = false

    public init() {}
}

/// What to draw, with every decision already made. Building it is pure, so
/// the whole display can be tested without a window.
public struct Scene: Equatable, Sendable {
    public var mode: Mode
    /// White on black normally. Black on white while an alert is showing.
    public var inverted: Bool
    /// The clock is paused: its digits go grey.
    public var dimmed: Bool
    public var time: String
    /// Replaces the time in the panel while an alert is showing.
    public var alertTitle: String?
    public var fills: [Double]
    public var phaseLabel: String
    public var stateLabel: String
    public var action: TimerAction
    public var actionLabel: String
    public var summary: String
    /// How far today is towards the goal, 0 to 1. Nil when there is no goal.
    public var goalFill: Double?
    public var music: MusicRow?

    /// How long an alert blinks before it settles on solid white.
    public static let blinkMs: Double = 3200
    static let blinkStepMs: Double = 400

    public static func make(state: NotchState, now: Double, reduceMotion: Bool = false) -> Scene {
        let status = state.status
        let alert = state.alert

        let mode: Mode =
            state.hovering || alert != nil
            ? .expanded : status?.hasRun == true ? .collapsed : .hidden

        var inverted = false
        if let alert {
            let age = now - alert.firedAt
            let blinking = !reduceMotion && age < blinkMs
            inverted = !blinking || Int(age / blinkStepMs).isMultiple(of: 2)
        }

        let action: TimerAction =
            state.pages == 0 ? .open : status?.isRunning == true ? .pause : .start
        let actionLabel =
            switch action {
            case .open: "open"
            case .pause: "pause"
            case .start: status?.isPaused == true ? "resume" : "start"
            }

        let stateLabel =
            if alert != nil {
                "done"
            } else {
                switch status?.clock {
                case .none: ""
                case .idle: "ready"
                case .running: "running"
                case .paused: "paused"
                }
            }

        var music: MusicRow?
        switch state.music {
        case .playing(let track), .paused(let track):
            let isPlaying = if case .playing = state.music { true } else { false }
            let position = track.positionMs + (isPlaying ? max(0, now - state.musicAt) : 0)
            music = MusicRow(
                name: track.name, artist: track.artist, isPlaying: isPlaying,
                progress: track.durationMs > 0 ? min(1, max(0, position / track.durationMs)) : 0,
                artworkURL: track.artworkUrl)
        default:
            music = nil
        }

        return Scene(
            mode: mode,
            inverted: inverted,
            dimmed: status?.isPaused == true,
            time: status.map { clockText($0.seconds(at: now)) } ?? "--:--",
            alertTitle: alert?.title,
            fills: status?.fills(at: now) ?? [0],
            phaseLabel: status?.phase.label ?? "lockin",
            stateLabel: stateLabel,
            action: action,
            actionLabel: actionLabel,
            summary: status.map(summaryText) ?? "open the timer to begin",
            goalFill: status.flatMap(goalFill),
            music: music)
    }

    private static func summaryText(_ status: Status) -> String {
        let sessions = status.todaySessions == 1 ? "1 session" : "\(status.todaySessions) sessions"
        let streak = status.streakDays == 1 ? "1 day" : "\(status.streakDays) days"
        let goal = goalOf(status).map { " / \(goalText($0))" } ?? ""
        return "today \(spanText(status.todayMs))\(goal) · \(sessions) · streak \(streak)"
    }

    private static func goalOf(_ status: Status) -> Double? {
        status.goalMs.flatMap { $0 > 0 ? $0 : nil }
    }

    private static func goalFill(_ status: Status) -> Double? {
        goalOf(status).map { min(1, status.todayMs / $0) }
    }
}
