// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "LockinNotch",
    platforms: [.macOS(.v14)],
    targets: [
        // Everything that can be decided without a screen: what the timer
        // says, when it is up, and what should be drawn.
        .target(name: "NotchCore"),
        // The window over the notch, its drawing, and the link to the server.
        .executableTarget(name: "LockinNotch", dependencies: ["NotchCore"]),
        .testTarget(name: "NotchCoreTests", dependencies: ["NotchCore"]),
    ]
)
