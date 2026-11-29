import Testing

@testable import NotchCore

@Suite struct AwayTrackerTests {
    private func working(_ phase: Phase = .focus, pauseWhenAway: Bool? = true) -> Status {
        Status(
            phase: phase, totalMs: 25 * minute, clock: .running(deadline: t0 + 25 * minute),
            pauseWhenAway: pauseWhenAway)
    }

    @Test func pausesARunningSessionWhenTheMacSleepsAndResumesItOnWake() {
        var away = AwayTracker()
        do {
            let answer = away.leave(.asleep, status: working(), now: t0)
            #expect(answer)
        }
        away.paused(true)
        #expect(away.isAway)
        do {
            let answer = away.comeBack(.asleep)
            #expect(answer)
        }
        #expect(!away.isAway)
        // Once, not every time something else comes back.
        do {
            let answer = away.comeBack(.asleep)
            #expect(!answer)
        }
    }

    @Test func pausesTheStopwatchToo() {
        var away = AwayTracker()
        do {
            let answer = away.leave(.locked, status: working(.stopwatch), now: t0)
            #expect(answer)
        }
    }

    @Test func leavesBreaksRunning() {
        for phase in [Phase.break, .longBreak] {
            var away = AwayTracker()
            do {
                let answer = away.leave(.asleep, status: working(phase), now: t0)
                #expect(!answer)
            }
            do {
                let answer = away.comeBack(.asleep)
                #expect(!answer)
            }
        }
    }

    @Test func leavesAloneWhatIsNotRunning() {
        let notRunning: [Status?] = [
            nil,
            Status(phase: .focus, totalMs: 25 * minute, clock: .idle, pauseWhenAway: true),
            Status(
                phase: .focus, totalMs: 25 * minute, clock: .paused(remainingMs: minute),
                pauseWhenAway: true),
            // Already over: its deadline has passed.
            Status(
                phase: .focus, totalMs: 25 * minute, clock: .running(deadline: t0 - 1),
                pauseWhenAway: true),
        ]
        for status in notRunning {
            var away = AwayTracker()
            do {
                let answer = away.leave(.asleep, status: status, now: t0)
                #expect(!answer)
            }
            // A session paused by hand is not resumed for its owner.
            do {
                let answer = away.comeBack(.asleep)
                #expect(!answer)
            }
        }
    }

    @Test func doesNothingWhenSwitchedOffOrNeverAskedFor() {
        for setting: Bool? in [false, nil] {
            var away = AwayTracker()
            do {
                let answer = away.leave(.asleep, status: working(pauseWhenAway: setting), now: t0)
                #expect(!answer)
            }
            do {
                let answer = away.comeBack(.asleep)
                #expect(!answer)
            }
        }
    }

    @Test func waitsForEveryReasonToPassBeforeResuming() {
        var away = AwayTracker()
        // The Mac locks as it goes to sleep, and is still locked when it wakes.
        do {
            let answer = away.leave(.locked, status: working(), now: t0)
            #expect(answer)
        }
        away.paused(true)
        do {
            let answer = away.leave(.asleep, status: working(), now: t0)
            #expect(!answer)
        }
        do {
            let answer = away.comeBack(.asleep)
            #expect(!answer)
        }
        #expect(away.isAway)
        do {
            let answer = away.comeBack(.locked)
            #expect(answer)
        }
    }

    @Test func doesNotResumeAPauseThatNeverHappened() {
        var away = AwayTracker()
        do {
            let answer = away.leave(.asleep, status: working(), now: t0)
            #expect(answer)
        }
        // No page was open to carry the pause out.
        away.paused(false)
        do {
            let answer = away.comeBack(.asleep)
            #expect(!answer)
        }
    }

    @Test func handlesComingBackWithoutHavingLeft() {
        var away = AwayTracker()
        do {
            let answer = away.comeBack(.locked)
            #expect(!answer)
        }
        #expect(!away.isAway)
    }
}
