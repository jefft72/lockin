import Testing

@testable import NotchCore

@Suite struct AlertLatchTests {
    let end = t0 + 25 * minute
    var running: Status { focus(.running(deadline: end)) }

    @Test func firesWhenTheClockRunsOut() {
        var latch = AlertLatch()
        latch.observe(running, now: t0)
        latch.tick(now: end - 1)
        #expect(latch.alert == nil)
        latch.tick(now: end + 150)
        #expect(latch.alert == Alert(phase: .focus, deadline: end, firedAt: end + 150))
        #expect(latch.alert?.title == "FOCUS DONE")
    }

    @Test func firesWhenThePageReportsTheEndBeforeOurOwnTickDoes() {
        var latch = AlertLatch()
        latch.observe(running, now: t0)
        // The page finished the run and is already armed for the break.
        latch.observe(Status(phase: .break, totalMs: 5 * minute, clock: .idle), now: end + 20)
        #expect(latch.alert?.phase == .focus)
    }

    @Test func firesOnceHoweverOftenTheSameFinishedRunIsReported() {
        var latch = AlertLatch()
        latch.observe(running, now: t0)
        latch.tick(now: end)
        latch.acknowledge()
        // With the page closed, the server keeps sending the run as it last knew it.
        latch.observe(running, now: end + 5000)
        latch.tick(now: end + 6000)
        #expect(latch.alert == nil)
    }

    @Test func staysUntilAcknowledged() {
        var latch = AlertLatch()
        latch.observe(running, now: t0)
        latch.tick(now: end)
        latch.tick(now: end + 60 * minute)
        latch.observe(
            Status(phase: .break, totalMs: 5 * minute, clock: .idle), now: end + 61 * minute)
        #expect(latch.alert != nil)
        latch.acknowledge()
        #expect(latch.alert == nil)
    }

    @Test func clearsItselfWhenTheNextRunStarts() {
        var latch = AlertLatch()
        latch.observe(running, now: t0)
        latch.tick(now: end)
        let next = Status(
            phase: .break, totalMs: 5 * minute, clock: .running(deadline: end + 6 * minute))
        latch.observe(next, now: end + minute)
        #expect(latch.alert == nil)
        latch.tick(now: end + 6 * minute)
        #expect(latch.alert?.title == "BREAK OVER")
    }

    @Test func pausingBankingOrResettingDisarmsIt() {
        let early: [Status] = [
            focus(.paused(remainingMs: 5 * minute)),
            focus(.idle),
            Status(phase: .break, totalMs: 5 * minute, clock: .idle),
        ]
        for status in early {
            var latch = AlertLatch()
            latch.observe(running, now: t0)
            latch.observe(status, now: t0 + 20 * minute)
            latch.tick(now: end + minute)
            #expect(latch.alert == nil)
        }
    }

    @Test func aResumedRunFiresAtItsNewDeadline() {
        var latch = AlertLatch()
        latch.observe(running, now: t0)
        latch.observe(focus(.paused(remainingMs: 15 * minute)), now: t0 + 10 * minute)
        latch.observe(focus(.running(deadline: end + 30 * minute)), now: t0 + 40 * minute)
        latch.tick(now: end + minute)
        #expect(latch.alert == nil)
        latch.tick(now: end + 30 * minute)
        #expect(latch.alert?.deadline == end + 30 * minute)
    }

    @Test func aRunWatchedLiveFiresEvenAfterALongSleep() {
        var latch = AlertLatch()
        latch.observe(running, now: t0)
        // The lid was shut mid-session and opened hours later.
        latch.tick(now: end + 300 * minute)
        #expect(latch.alert != nil)
    }

    @Test func aRunFirstSeenLongAfterItEndedIsNotNews() {
        var latch = AlertLatch()
        latch.observe(running, now: end + AlertLatch.staleAfterMs + 1)
        #expect(latch.alert == nil)
    }

    @Test func aRunFirstSeenJustAfterItEndedStillFires() {
        var latch = AlertLatch()
        latch.observe(running, now: end + minute)
        #expect(latch.alert?.phase == .focus)
    }

    @Test func namesTheStopwatchCap() {
        var latch = AlertLatch()
        let cap = 180 * minute
        latch.observe(
            Status(phase: .stopwatch, totalMs: cap, clock: .running(deadline: t0 + cap)), now: t0)
        latch.tick(now: t0 + cap)
        #expect(latch.alert?.title == "3 HOURS UP")
    }
}
