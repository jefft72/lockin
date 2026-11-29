import Foundation

/// Command line options. `study` passes the port of the server to follow.
struct Options {
    var port = 2525
    var snapshotDirectory: String?

    init(arguments: [String]) {
        var rest = arguments[...]
        while let flag = rest.popFirst() {
            switch flag {
            case "--port":
                if let value = rest.popFirst(), let port = Int(value), (1...65535).contains(port) {
                    self.port = port
                }
            case "--snapshot":
                snapshotDirectory = rest.popFirst()
            default:
                break
            }
        }
    }
}
