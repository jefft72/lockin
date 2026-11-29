import Foundation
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

    private func send(_ method: String, _ path: String) async -> Data? {
        var request = URLRequest(url: base.appending(path: path))
        request.httpMethod = method
        request.timeoutInterval = 6
        // The server only takes commands from its own origin carrying this
        // header, which keeps other web pages out. This app plays by the same rule.
        request.setValue(base.absoluteString, forHTTPHeaderField: "Origin")
        request.setValue("1", forHTTPHeaderField: "x-lockin-bridge")
        guard let (data, response) = try? await session.data(for: request),
            let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode)
        else { return nil }
        return data
    }
}
