import Foundation

/// A run reached its end. Shown until someone has seen it.
public struct Alert: Equatable, Sendable {
    public let phase: Phase
    public let deadline: Double
    /// When the notch noticed, which is when it starts blinking.
    public let firedAt: Double

    public init(phase: Phase, deadline: Double, firedAt: Double) {
        self.phase = phase
        self.deadline = deadline
        self.firedAt = firedAt
    }

    public var title: String {
        switch phase {
        case .focus: "FOCUS DONE"
        case .break, .longBreak: "BREAK OVER"
        case .stopwatch: "3 HOURS UP"
        }
    }
}

/// Watches the status for a run reaching its deadline.
///
/// It works from the deadline alone rather than waiting for the page to say
/// the run finished, so the alert is on time even when the tab is throttled,
/// asleep or closed. Banking early, pausing or resetting disarms it: only a
/// clock that actually runs out fires.
public struct AlertLatch: Sendable {
    /// A deadline first seen already this far in the past is history, not news.
    public static let staleAfterMs: Double = 10 * 60 * 1000

    private struct Armed: Sendable {
        let phase: Phase
        let deadline: Double
        /// Whether the deadline was still ahead when this run was first seen.
        let seenLive: Bool
    }

    private var armed: Armed?
    private var lastFired: Double?
    public private(set) var alert: Alert?

    public init() {}

    /// Call with every status the server sends.
    public mutating func observe(_ status: Status?, now: Double) {
        // The page may report the run over a moment before our own tick notices.
        tick(now: now)
        guard let status, case .running(let deadline) = status.clock else {
            armed = nil
            return
        }
        if deadline > now {
            // A new run is under way, so the last one ending is old news.
            alert = nil
        }
        let seenLive = armed?.deadline == deadline ? armed?.seenLive ?? false : deadline > now
        armed = Armed(phase: status.phase, deadline: deadline, seenLive: seenLive)
        tick(now: now)
    }

    /// Call often while a run is going.
    public mutating func tick(now: Double) {
        guard let run = armed, now >= run.deadline else { return }
        armed = nil
        // With the page closed the same finished run is reported again and again.
        guard lastFired != run.deadline else { return }
        lastFired = run.deadline
        guard run.seenLive || now - run.deadline <= Self.staleAfterMs else { return }
        alert = Alert(phase: run.phase, deadline: run.deadline, firedAt: now)
    }

    public mutating func acknowledge() {
        alert = nil
    }
}
