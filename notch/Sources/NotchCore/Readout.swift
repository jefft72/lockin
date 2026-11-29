import Foundation

extension Status {
    public var isRunning: Bool {
        if case .running = clock { true } else { false }
    }

    public var isPaused: Bool {
        if case .paused = clock { true } else { false }
    }

    /// A run exists, whether or not its clock is moving.
    public var hasRun: Bool { clock != .idle }

    public func remainingMs(at now: Double) -> Double {
        switch clock {
        case .idle: totalMs
        case .running(let deadline): min(totalMs, max(0, deadline - now))
        case .paused(let remainingMs): remainingMs
        }
    }

    public func elapsedMs(at now: Double) -> Double { totalMs - remainingMs(at: now) }

    /// The whole seconds the clock should show. A second only counts once it
    /// is fully spent: a countdown reads its full length at the start and zero
    /// exactly when it ends, and a stopwatch starts at zero. Same rule as the page.
    public func seconds(at now: Double) -> Int {
        phase.countsUp
            ? Int((elapsedMs(at: now) / 1000).rounded(.down))
            : Int((remainingMs(at: now) / 1000).rounded(.up))
    }

    /// How full each stretch of the run is, 0 to 1. A break, which has no
    /// stretches, is one bar.
    public func fills(at now: Double) -> [Double] {
        let elapsed = elapsedMs(at: now)
        let ends = stretchEnds.isEmpty ? [totalMs] : stretchEnds
        var start = 0.0
        return ends.map { end in
            defer { start = end }
            guard end > start else { return elapsed >= end ? 1 : 0 }
            return min(1, max(0, (elapsed - start) / (end - start)))
        }
    }
}

/// "24:13". Minutes grow a third digit past 99.
public func clockText(_ totalSeconds: Int) -> String {
    let seconds = max(0, totalSeconds)
    return String(format: "%02d:%02d", seconds / 60, seconds % 60)
}

/// A daily goal: "5h" when it is whole hours, otherwise like any other span.
public func goalText(_ ms: Double) -> String {
    let minutes = Int((max(0, ms) / 60_000).rounded(.down))
    return minutes >= 60 && minutes % 60 == 0 ? "\(minutes / 60)h" : spanText(ms)
}

/// A span of time for humans: "45m", "1h 05m". Rounds down to whole minutes.
public func spanText(_ ms: Double) -> String {
    let minutes = Int((max(0, ms) / 60_000).rounded(.down))
    return minutes < 60 ? "\(minutes)m" : String(format: "%dh %02dm", minutes / 60, minutes % 60)
}
