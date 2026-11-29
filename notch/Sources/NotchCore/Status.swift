import Foundation

/// The four things the timer can be doing. Mirrors `Phase` in the web app.
public enum Phase: String, Decodable, Sendable, CaseIterable {
    case focus
    case `break`
    case longBreak
    case stopwatch

    public var label: String {
        switch self {
        case .focus: "focus"
        case .break: "break"
        case .longBreak: "long break"
        case .stopwatch: "stopwatch"
        }
    }

    /// The stopwatch shows time gone. Everything else shows time left.
    public var countsUp: Bool { self == .stopwatch }

    /// Work is what gets banked. Breaks are not.
    public var isWork: Bool { self == .focus || self == .stopwatch }
}

/// A running clock is a deadline, not a count: it stays right with no updates.
public enum Clock: Equatable, Sendable {
    case idle
    case running(deadline: Double)
    case paused(remainingMs: Double)
}

extension Clock: Decodable {
    private enum Key: String, CodingKey { case kind, deadline, remainingMs }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        switch try container.decode(String.self, forKey: .kind) {
        case "idle":
            self = .idle
        case "running":
            self = .running(deadline: try container.decode(Double.self, forKey: .deadline))
        case "paused":
            self = .paused(remainingMs: try container.decode(Double.self, forKey: .remainingMs))
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: container, debugDescription: "unknown clock: \(other)")
        }
    }
}

/// The timer as the page publishes it. Mirrors `Status` in the web app. All
/// times are milliseconds, and deadlines are milliseconds since 1970.
public struct Status: Equatable, Sendable, Decodable {
    public var phase: Phase
    /// Length of the current run, or of the one that would start now.
    public var totalMs: Double
    public var clock: Clock
    /// Where each stretch of the run ends, as elapsed time. Empty for breaks.
    public var stretchEnds: [Double]
    public var todayMs: Double
    public var todaySessions: Int
    public var streakDays: Int
    /// Focus time aimed for today. Missing or 0 when there is no goal.
    public var goalMs: Double?
    /// Whether a session should be paused when the Mac sleeps or locks.
    /// Missing from pages that predate the setting, which means no.
    public var pauseWhenAway: Bool?

    public init(
        phase: Phase, totalMs: Double, clock: Clock, stretchEnds: [Double] = [],
        todayMs: Double = 0, todaySessions: Int = 0, streakDays: Int = 0,
        goalMs: Double? = nil, pauseWhenAway: Bool? = nil
    ) {
        self.phase = phase
        self.totalMs = totalMs
        self.clock = clock
        self.stretchEnds = stretchEnds
        self.todayMs = todayMs
        self.todaySessions = todaySessions
        self.streakDays = streakDays
        self.goalMs = goalMs
        self.pauseWhenAway = pauseWhenAway
    }
}

/// What the server says down the event stream.
public enum ServerMessage: Equatable, Sendable {
    /// `pages` is how many open pages could act on a command.
    case status(rev: Int, pages: Int, status: Status?)
    /// The server is shutting down on purpose.
    case bye

    private struct Envelope: Decodable {
        let type: String
        let rev: Int?
        let pages: Int?
        let status: Status?
    }

    /// Reads one line of the stream. Every message is a single `data:` line,
    /// so there is nothing to assemble. Anything else on the stream
    /// (heartbeats, blank lines, messages meant for pages) is nil.
    public static func parse(line: String) -> ServerMessage? {
        guard line.hasPrefix("data:") else { return nil }
        return parse(json: Data(line.dropFirst(5).trimmingCharacters(in: .whitespaces).utf8))
    }

    /// Reads a message on its own, as `GET /api/session` returns it.
    public static func parse(json: Data) -> ServerMessage? {
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: json)
        else { return nil }
        switch envelope.type {
        case "bye":
            return .bye
        case "status":
            guard let rev = envelope.rev, let pages = envelope.pages else { return nil }
            return .status(rev: rev, pages: pages, status: envelope.status)
        default:
            return nil
        }
    }
}

public struct Track: Equatable, Sendable, Decodable {
    public var name: String
    public var artist: String
    public var durationMs: Double
    public var positionMs: Double
    /// Where the album cover can be fetched, when there is one.
    public var artworkUrl: String?

    public init(
        name: String, artist: String, durationMs: Double, positionMs: Double,
        artworkUrl: String? = nil
    ) {
        self.name = name
        self.artist = artist
        self.durationMs = durationMs
        self.positionMs = positionMs
        self.artworkUrl = artworkUrl
    }
}

/// What the Spotify bridge reports. Mirrors `NowPlaying` in the web app.
public enum NowPlaying: Equatable, Sendable {
    case unsupported
    case closed
    case stopped
    case playing(Track)
    case paused(Track)
}

extension NowPlaying: Decodable {
    private enum Key: String, CodingKey { case state, track }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Key.self)
        switch try container.decode(String.self, forKey: .state) {
        case "unsupported": self = .unsupported
        case "closed": self = .closed
        case "stopped": self = .stopped
        case "playing": self = .playing(try container.decode(Track.self, forKey: .track))
        case "paused": self = .paused(try container.decode(Track.self, forKey: .track))
        case let other:
            throw DecodingError.dataCorruptedError(
                forKey: .state, in: container, debugDescription: "unknown state: \(other)")
        }
    }
}
