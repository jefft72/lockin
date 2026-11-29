import AppKit
import NotchCore

// Lines reach the log file as they are printed, not when a buffer fills.
setvbuf(stdout, nil, _IOLBF, 0)

let options = Options(arguments: Array(CommandLine.arguments.dropFirst()))

if let directory = options.snapshotDirectory {
    // A development aid: draws every state to image files and exits.
    exit(renderSnapshots(to: directory) ? 0 : 1)
}

let application = NSApplication.shared
let delegate = AppDelegate(port: options.port)
application.delegate = delegate
// No Dock icon, no menu bar, never the active app.
application.setActivationPolicy(.accessory)
application.run()
