import AppKit
import NotchCore

/// Talks to the local `study` server: follows its event stream, and sends the
/// few commands the panel offers.
@MainActor
final class ServerClient {
    let base: URL
    private let session: URLSession

    /// How long the server may be unreachable before it is taken to be gone.
    private static let patience: TimeInterval = 5
    private static let retryDelay = Duration.milliseconds(400)

    init(port: Int) {
        base = URL(string: "http://127.0.0.1:\(port)")!
        let configuration = URLSessionConfiguration.ephemeral
        // The stream sends a heartbeat every 15 seconds. Longer silence than
        // this means the connection is dead even if nobody said so.
        configuration.timeoutIntervalForRequest = 45
        configuration.timeoutIntervalForResource = .infinity
        configuration.waitsForConnectivity = false
        session = URLSession(configuration: configuration)
    }

    /// Follows the server until it says goodbye or stays unreachable, handing
    /// over each message as it arrives. Returns when there is no server left
    /// to follow, which is this app's cue to quit.
    func follow(_ handle: (ServerMessage) -> Void) async {
        var downSince: Date?
        while !Task.isCancelled {
            do {
                let url = base.appending(path: "api/session/events")
                    .appending(queryItems: [URLQueryItem(name: "role", value: "notch")])
                let (bytes, response) = try await session.bytes(from: url)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                    throw URLError(.badServerResponse)
                }
                downSince = nil
                for try await line in bytes.lines {
                    guard let message = ServerMessage.parse(line: line) else { continue }
                    if message == .bye { return }
                    handle(message)
                }
            } catch {
                // Refused, reset or timed out: all the same from here.
            }
            // A restart takes well under a second. Anything longer is a stop.
            let since = downSince ?? Date()
            downSince = since
            if Date().timeIntervalSince(since) > Self.patience { return }
            try? await Task.sleep(for: Self.retryDelay)
        }
    }

    /// Asks the open pages to start or pause the timer.
    func timer(_ command: String) async {
        _ = await send("POST", "api/session/\(command)")
    }

    /// Pauses the timer and does not return until a page has confirmed it,
    /// or it is clear none will. This blocks on purpose: it is called as the
    /// Mac goes to sleep, and the Mac waits for the caller before it does.
    func pauseAndWait(timeout: TimeInterval = 1.5) -> Bool {
        final class Outcome: @unchecked Sendable {
            private let lock = NSLock()
            private var confirmed = false
            func set(_ value: Bool) { lock.withLock { confirmed = value } }
            var value: Bool { lock.withLock { confirmed } }
        }
        struct Reply: Decodable { let confirmed: Bool }

        let url = base.appending(path: "api/session/pause")
            .appending(queryItems: [URLQueryItem(name: "confirm", value: "1")])
        let outcome = Outcome()
        let done = DispatchSemaphore(value: 0)
        // The reply arrives on the session's own queue, so waiting here is safe.
        let task = session.dataTask(with: command("POST", url)) { data, _, _ in
            if let data, let reply = try? JSONDecoder().decode(Reply.self, from: data) {
                outcome.set(reply.confirmed)
            }
            done.signal()
        }
        task.resume()
        if done.wait(timeout: .now() + timeout) == .timedOut { task.cancel() }
        return outcome.value
    }

    /// Asks the server where the timer stands right now, rather than trusting
    /// the last thing heard on the stream.
    func status() async -> Status? {
        guard let data = await send("GET", "api/session"),
            case .status(_, _, let status) = ServerMessage.parse(json: data)
        else { return nil }
        return status
    }

    /// Fetches an album cover. Only over HTTPS, and nothing implausibly large.
    func image(_ url: URL) async -> NSImage? {
        guard url.scheme == "https",
            let (data, response) = try? await session.data(from: url),
            (response as? HTTPURLResponse)?.statusCode == 200, data.count < 5_000_000
        else { return nil }
        return NSImage(data: data)
    }

    func nowPlaying() async -> NowPlaying? {
        await decode(send("GET", "api/spotify"))
    }

    /// Sends a transport command and returns what is playing afterwards.
    func music(_ command: String) async -> NowPlaying? {
        await decode(send("POST", "api/spotify/\(command)"))
    }

    private func decode(_ data: Data?) -> NowPlaying? {
        data.flatMap { try? JSONDecoder().decode(NowPlaying.self, from: $0) }
    }

    private func command(_ method: String, _ url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = 6
        // The server only takes commands from its own origin carrying this
        // header, which keeps other web pages out. This app plays by the same rule.
        request.setValue(base.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("1", forHTTPHeaderField: "x-lockin-bridge")
        return request
    }

    private func send(_ method: String, _ path: String) async -> Data? {
        let request = command(method, base.appending(path: path))
        guard let (data, response) = try? await session.data(for: request),
            let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode)
        else { return nil }
        return data
    }
}
