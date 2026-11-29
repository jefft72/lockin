import Foundation
import Testing

@testable import NotchCore

private func state(
    _ status: Status?, pages: Int = 1, hovering: Bool = false, alert: Alert? = nil,
    music: NowPlaying? = nil, musicAt: Double = t0
) -> NotchState {
    var state = NotchState()
    state.status = status
    state.pages = pages
    state.hovering = hovering
    state.alert = alert
    state.music = music
    state.musicAt = musicAt
    return state
}

@Suite struct SceneTests {
    let running = focus(.running(deadline: t0 + 25 * minute))

    @Test func staysOutOfSightUntilThereIsARun() {
        #expect(Scene.make(state: state(nil), now: t0).mode == .hidden)
        #expect(Scene.make(state: state(focus(.idle)), now: t0).mode == .hidden)
        #expect(Scene.make(state: state(running), now: t0).mode == .collapsed)
        #expect(
            Scene.make(state: state(focus(.paused(remainingMs: 1))), now: t0).mode == .collapsed)
    }

    @Test func opensForThePointerAndForAnAlert() {
        #expect(Scene.make(state: state(nil, hovering: true), now: t0).mode == .expanded)
        let alert = Alert(phase: .focus, deadline: t0, firedAt: t0)
        #expect(Scene.make(state: state(focus(.idle), alert: alert), now: t0).mode == .expanded)
    }

    @Test func showsTheCountdownAndItsProgress() {
        let scene = Scene.make(state: state(running), now: t0 + 10 * minute + 47_000)
        #expect(scene.time == "14:13")
        #expect(scene.fills.count == 4)
        #expect(scene.fills[0] == 1)
        #expect(scene.phaseLabel == "focus")
        #expect(scene.stateLabel == "running")
        #expect(!scene.dimmed && !scene.inverted)
        #expect(scene.alertTitle == nil)
    }

    @Test func offersTheActionThatFitsTheClock() {
        func action(_ status: Status?, pages: Int = 1) -> String {
            Scene.make(state: state(status, pages: pages), now: t0).actionLabel
        }
        #expect(action(focus(.idle)) == "start")
        #expect(action(running) == "pause")
        #expect(action(focus(.paused(remainingMs: 1))) == "resume")
        // With no page open nothing could carry a command out.
        #expect(action(running, pages: 0) == "open")
        #expect(action(nil, pages: 0) == "open")
        #expect(Scene.make(state: state(running, pages: 0), now: t0).action == .open)
    }

    @Test func greysOutAPausedClock() {
        let scene = Scene.make(state: state(focus(.paused(remainingMs: 15 * minute))), now: t0)
        #expect(scene.dimmed)
        #expect(scene.stateLabel == "paused")
        #expect(scene.time == "15:00")
    }

    @Test func summarisesTodayWithTheRightPlurals() {
        var status = focus(.idle)
        status.todayMs = 100 * minute
        status.todaySessions = 3
        status.streakDays = 7
        #expect(
            Scene.make(state: state(status), now: t0).summary
                == "today 1h 40m · 3 sessions · streak 7 days")
        status.todaySessions = 1
        status.streakDays = 1
        #expect(
            Scene.make(state: state(status), now: t0).summary
                == "today 1h 40m · 1 session · streak 1 day")
    }

    @Test func showsTheGoalWhenThereIsOne() {
        var status = focus(.idle)
        status.todayMs = 100 * minute
        status.todaySessions = 3
        status.streakDays = 7
        // An older page sends no goal at all.
        #expect(Scene.make(state: state(status), now: t0).goalFill == nil)
        status.goalMs = 0
        #expect(Scene.make(state: state(status), now: t0).goalFill == nil)

        status.goalMs = 300 * minute
        let scene = Scene.make(state: state(status), now: t0)
        #expect(scene.summary == "today 1h 40m / 5h · 3 sessions · streak 7 days")
        #expect(scene.goalFill == 100.0 / 300.0)

        status.goalMs = 90 * minute
        let past = Scene.make(state: state(status), now: t0)
        #expect(past.summary == "today 1h 40m / 1h 30m · 3 sessions · streak 7 days")
        #expect(past.goalFill == 1)
    }

    @Test func hasSomethingToSayBeforeAnyPageHasReported() {
        let scene = Scene.make(state: state(nil, pages: 0, hovering: true), now: t0)
        #expect(scene.time == "--:--")
        #expect(scene.phaseLabel == "lockin")
        #expect(scene.stateLabel == "")
        #expect(scene.summary == "open the timer to begin")
    }

    @Test func anAlertBlinksThenHoldsInverted() {
        let alert = Alert(phase: .focus, deadline: t0, firedAt: t0)
        func inverted(_ age: Double, reduceMotion: Bool = false) -> Bool {
            Scene.make(
                state: state(focus(.idle), alert: alert), now: t0 + age, reduceMotion: reduceMotion
            ).inverted
        }
        #expect(inverted(0))
        #expect(!inverted(400))
        #expect(inverted(800))
        #expect(!inverted(1200))
        #expect(inverted(Scene.blinkMs))
        #expect(inverted(Scene.blinkMs + 60 * minute))
        // No blinking for anyone who has asked for less motion.
        #expect(inverted(400, reduceMotion: true))

        let scene = Scene.make(state: state(focus(.idle), alert: alert), now: t0)
        #expect(scene.alertTitle == "FOCUS DONE")
        #expect(scene.stateLabel == "done")
    }

    @Test func showsMusicOnlyWhenThereIsATrack() {
        let track = Track(
            name: "Midnight City", artist: "M83", durationMs: 240_000, positionMs: 60_000)
        for nothing: NowPlaying? in [nil, .unsupported, .closed, .stopped] {
            #expect(Scene.make(state: state(running, music: nothing), now: t0).music == nil)
        }
        let playing = Scene.make(state: state(running, music: .playing(track)), now: t0).music
        #expect(
            playing
                == MusicRow(
                    name: "Midnight City", artist: "M83", isPlaying: true, progress: 0.25,
                    artworkURL: nil))
        var withCover = track
        withCover.artworkUrl = "https://i.scdn.co/image/abc"
        let scene = Scene.make(state: state(running, music: .paused(withCover)), now: t0)
        #expect(scene.music?.artworkURL == "https://i.scdn.co/image/abc")
    }

    @Test func movesAPlayingTrackAlongBetweenReads() {
        let track = Track(name: "a", artist: "b", durationMs: 240_000, positionMs: 60_000)
        func progress(_ music: NowPlaying, after ms: Double) -> Double? {
            Scene.make(state: state(running, music: music), now: t0 + ms).music?.progress
        }
        #expect(progress(.playing(track), after: 60_000) == 0.5)
        #expect(progress(.paused(track), after: 60_000) == 0.25)
        #expect(progress(.playing(track), after: 999_000) == 1)
    }
}

@Suite struct LayoutTests {
    let metrics = NotchMetrics(width: 220, height: 38, hasNotch: true)
    let screen = CGRect(x: 0, y: 0, width: 1800, height: 1169)
    let running = focus(.running(deadline: t0 + 25 * minute))

    private func size(_ state: NotchState) -> CGSize {
        Layout.size(for: Scene.make(state: state, now: t0), metrics: metrics)
    }

    @Test func hidesExactlyBehindTheNotchWhenIdle() {
        #expect(size(state(focus(.idle))) == CGSize(width: 220, height: 38))
    }

    @Test func reachesPastTheNotchOnBothSidesWhileRunning() {
        #expect(size(state(running)) == CGSize(width: 220 + 2 * Layout.ear, height: 38))
    }

    @Test func growsTallerWhenThereIsMusicToShow() {
        let plain = size(state(running, hovering: true))
        let track = Track(name: "a", artist: "b", durationMs: 1, positionMs: 0)
        let withMusic = size(state(running, hovering: true, music: .playing(track)))
        #expect(plain.width == 400 && withMusic.width == 400)
        let expected: CGFloat = 38 + 96 + 2 + 16
        #expect(plain.height == expected)
        #expect(withMusic.height > plain.height)
    }

    @Test func hangsFromTheTopOfTheScreenCentredOnTheNotch() {
        let frame = Layout.frame(size: CGSize(width: 400, height: 152), screen: screen)
        #expect(frame == CGRect(x: 700, y: 1017, width: 400, height: 152))
        #expect(frame.maxY == screen.maxY)
        #expect(frame.midX == screen.midX)
    }

    @Test func followsAScreenThatIsNotAtTheOrigin() {
        let external = CGRect(x: 1800, y: 200, width: 2560, height: 1440)
        let frame = Layout.frame(size: CGSize(width: 364, height: 38), screen: external)
        #expect(frame.midX == external.midX)
        #expect(frame.maxY == external.maxY)
    }

    @Test func aScreenWithoutANotchGetsAStandIn() {
        let virtual = NotchMetrics.virtual(menuBarHeight: 24)
        #expect(!virtual.hasNotch)
        #expect(Layout.panelWidth(virtual) == Layout.minimumPanelWidth)
    }
}
