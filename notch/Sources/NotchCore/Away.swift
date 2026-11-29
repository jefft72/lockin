import Foundation

/// Why nobody is at the Mac.
public enum AwayReason: Hashable, Sendable {
    /// The Mac is asleep: the lid is shut, or it was put to sleep.
    case asleep
    /// The screen is locked.
    case locked
    /// Another user has the screen.
    case switchedOut
}

/// Decides when a session should be paused because nobody is at the Mac, and
/// when to carry on.
///
/// Reasons overlap: a Mac usually locks as it sleeps and is still locked when
/// it wakes. So it pauses at the first reason to arrive and resumes only when
/// the last one has gone, and only a session it paused itself. A session
/// someone paused by hand stays paused.
///
/// Only work is paused. A break keeps running, so its end is still honest.
public struct AwayTracker: Sendable {
    private var reasons: Set<AwayReason> = []
    private var pausedSession = false

    public init() {}

    public var isAway: Bool { !reasons.isEmpty }

    /// Records a reason for being away. True if the session should be paused now.
    public mutating func leave(_ reason: AwayReason, status: Status?, now: Double) -> Bool {
        let wasAway = isAway
        reasons.insert(reason)
        guard !wasAway, let status, status.pauseWhenAway == true, status.phase.isWork,
            case .running(let deadline) = status.clock, deadline > now
        else { return false }
        return true
    }

    /// Records whether the pause asked for by `leave` actually happened.
    public mutating func paused(_ confirmed: Bool) {
        pausedSession = confirmed
    }

    /// Records a reason going away. True if the session should be resumed now.
    public mutating func comeBack(_ reason: AwayReason) -> Bool {
        reasons.remove(reason)
        guard !isAway, pausedSession else { return false }
        pausedSession = false
        return true
    }
}
