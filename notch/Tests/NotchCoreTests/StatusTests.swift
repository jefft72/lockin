import Foundation
import Testing

@testable import NotchCore

let t0 = 1_800_000_000_000.0
let minute = 60_000.0

func focus(_ clock: Clock, total: Double = 25 * minute) -> Status {
    Status(
        phase: .focus, totalMs: total, clock: clock,
        stretchEnds: [0.25, 0.5, 0.75, 1].map { $0 * total })
}

@Suite struct ServerMessageTests {
    @Test func readsAStatusLineExactlyAsTheServerWritesIt() {
        // Copied from what `GET /api/session/events` sends for a running focus session.
        let line =
            #"data: {"type":"status","rev":3,"pages":1,"status":{"phase":"focus","totalMs":1500000,"clock":{"kind":"running","deadline":1800001500000},"stretchEnds":[375000,750000,1125000,1500000],"todayMs":6000000,"todaySessions":3,"streakDays":7}}"#
        let expected = Status(
            phase: .focus, totalMs: 25 * minute, clock: .running(deadline: t0 + 25 * minute),
            stretchEnds: [375_000, 750_000, 1_125_000, 1_500_000],
            todayMs: 100 * minute, todaySessions: 3, streakDays: 7)
        #expect(ServerMessage.parse(line: line) == .status(rev: 3, pages: 1, status: expected))
    }

    @Test func readsTheSettingsNewerPagesSend() {
        let line =
            #"data: {"type":"status","rev":1,"pages":1,"status":{"phase":"focus","totalMs":1500000,"clock":{"kind":"idle"},"stretchEnds":[],"todayMs":0,"todaySessions":0,"streakDays":0,"goalMs":18000000,"pauseMusic":true,"pauseWhenAway":true}}"#
        guard case .status(_, _, let status) = ServerMessage.parse(line: line) else {
            Issue.record("not a status")
            return
        }
        #expect(status?.goalMs == 300 * minute)
        #expect(status?.pauseWhenAway == true)
    }

    @Test func readsAMessageOnItsOwnAsTheStatusEndpointReturnsIt() {
        let json = #"{"type":"status","rev":4,"pages":2,"status":null}"#
        #expect(
            ServerMessage.parse(json: Data(json.utf8)) == .status(rev: 4, pages: 2, status: nil))
        #expect(ServerMessage.parse(json: Data("nope".utf8)) == nil)
    }

    @Test func readsEveryKindOfClockAndPhase() {
        func clock(_ json: String) -> Clock? {
            let line =
                #"data: {"type":"status","rev":1,"pages":0,"status":{"phase":"longBreak","totalMs":900000,"clock":\#(json),"stretchEnds":[],"todayMs":0,"todaySessions":0,"streakDays":0}}"#
            guard case .status(_, _, let status) = ServerMessage.parse(line: line) else {
                return nil
            }
            #expect(status?.phase == .longBreak)
            return status?.clock
        }
        #expect(clock(#"{"kind":"idle"}"#) == .idle)
        #expect(clock(#"{"kind":"paused","remainingMs":1234}"#) == .paused(remainingMs: 1234))
        #expect(clock(#"{"kind":"running","deadline":99}"#) == .running(deadline: 99))
        #expect(clock(#"{"kind":"melting"}"#) == nil)
    }

    @Test func aServerThatKnowsNothingSendsNoStatus() {
        let line = #"data: {"type":"status","rev":0,"pages":0,"status":null}"#
        #expect(ServerMessage.parse(line: line) == .status(rev: 0, pages: 0, status: nil))
    }

    @Test func readsGoodbye() {
        #expect(ServerMessage.parse(line: #"data: {"type":"bye"}"#) == .bye)
    }

    @Test func ignoresEverythingElseOnTheStream() {
        let noise = [
            "", ": beat", "event: status", "data:", "data: not json",
            #"data: {"type":"command","event":{"type":"start","now":1,"id":"a"}}"#,
            #"data: {"type":"status","rev":1}"#,
            #"data: {"type":"status","rev":1,"pages":0,"status":{"phase":"nap"}}"#,
        ]
        for line in noise {
            #expect(ServerMessage.parse(line: line) == nil, "\(line)")
        }
    }
}

@Suite struct NowPlayingTests {
    private func decode(_ json: String) -> NowPlaying? {
        try? JSONDecoder().decode(NowPlaying.self, from: Data(json.utf8))
    }

    @Test func readsWhatTheBridgeReports() {
        #expect(decode(#"{"state":"closed"}"#) == .closed)
        #expect(decode(#"{"state":"stopped"}"#) == .stopped)
        #expect(decode(#"{"state":"unsupported"}"#) == .unsupported)
        let track = Track(
            name: "Midnight City", artist: "M83", durationMs: 240_000, positionMs: 60_000)
        let json =
            #"{"state":"playing","track":{"id":"spotify:track:1","name":"Midnight City","artist":"M83","album":"x","durationMs":240000,"positionMs":60000}}"#
        #expect(decode(json) == .playing(track))
        #expect(decode(json.replacingOccurrences(of: "playing", with: "paused")) == .paused(track))

        var withCover = track
        withCover.artworkUrl = "https://i.scdn.co/image/abc"
        let coverJson = json.replacingOccurrences(
            of: #""positionMs":60000"#,
            with: #""positionMs":60000,"artworkUrl":"https://i.scdn.co/image/abc""#)
        #expect(decode(coverJson) == .playing(withCover))
        let noCover = json.replacingOccurrences(
            of: #""positionMs":60000"#, with: #""positionMs":60000,"artworkUrl":null"#)
        #expect(decode(noCover) == .playing(track))
    }

    @Test func refusesNonsense() {
        #expect(decode(#"{"state":"playing"}"#) == nil)
        #expect(decode(#"{"state":"dancing"}"#) == nil)
    }
}

@Suite struct ReadoutTests {
    @Test func aCountdownRoundsUpSoTheLastSecondShowsUntilItIsSpent() {
        let running = focus(.running(deadline: t0 + 25 * minute))
        #expect(focus(.idle).seconds(at: t0) == 25 * 60)
        #expect(running.seconds(at: t0 + 1) == 25 * 60)
        #expect(running.seconds(at: t0 + 1000) == 25 * 60 - 1)
        #expect(running.seconds(at: t0 + 25 * minute - 1) == 1)
        #expect(running.seconds(at: t0 + 25 * minute) == 0)
        #expect(running.seconds(at: t0 + 99 * minute) == 0)
    }

    @Test func aStopwatchRoundsDownSoASecondShowsOnlyOnceItHasPassed() {
        let cap = 180 * minute
        let idle = Status(phase: .stopwatch, totalMs: cap, clock: .idle)
        let running = Status(phase: .stopwatch, totalMs: cap, clock: .running(deadline: t0 + cap))
        #expect(idle.seconds(at: t0) == 0)
        #expect(running.seconds(at: t0 + 999) == 0)
        #expect(running.seconds(at: t0 + 1000) == 1)
        #expect(running.seconds(at: t0 + 61 * minute + 500) == 61 * 60)
    }

    @Test func aPausedClockDoesNotMove() {
        let paused = focus(.paused(remainingMs: 15 * minute))
        #expect(paused.seconds(at: t0) == 15 * 60)
        #expect(paused.seconds(at: t0 + 99 * minute) == 15 * 60)
        #expect(paused.elapsedMs(at: t0) == 10 * minute)
    }

    @Test func neverShowsMoreThanTheRunIsLong() {
        // A deadline further off than the run is long means two clocks disagree.
        let skewed = focus(.running(deadline: t0 + 400 * minute))
        #expect(skewed.seconds(at: t0) == 25 * 60)
    }

    @Test func fillsEachStretchInTurn() {
        let running = focus(.running(deadline: t0 + 25 * minute))
        #expect(running.fills(at: t0) == [0, 0, 0, 0])
        #expect(running.fills(at: t0 + 10 * minute) == [1, 0.6, 0, 0])
        #expect(running.fills(at: t0 + 25 * minute) == [1, 1, 1, 1])
    }

    @Test func fillsUnevenStretchesAtTheirOwnPace() {
        let cap = 180 * minute
        let stopwatch = Status(
            phase: .stopwatch, totalMs: cap, clock: .running(deadline: t0 + cap),
            stretchEnds: [25, 50, 90, 180].map { $0 * minute })
        #expect(stopwatch.fills(at: t0 + 70 * minute) == [1, 1, 0.5, 0])
    }

    @Test func aBreakIsASingleBar() {
        let onBreak = Status(
            phase: .break, totalMs: 5 * minute, clock: .running(deadline: t0 + 5 * minute))
        #expect(onBreak.fills(at: t0 + 2 * minute) == [0.4])
    }

    @Test func formatsClocksAndSpans() {
        #expect(clockText(25 * 60) == "25:00")
        #expect(clockText(61) == "01:01")
        #expect(clockText(180 * 60) == "180:00")
        #expect(clockText(-5) == "00:00")
        #expect(spanText(0) == "0m")
        #expect(spanText(45 * minute + 59_000) == "45m")
        #expect(spanText(65 * minute) == "1h 05m")
        #expect(goalText(300 * minute) == "5h")
        #expect(goalText(330 * minute) == "5h 30m")
        #expect(goalText(30 * minute) == "30m")
    }
}
