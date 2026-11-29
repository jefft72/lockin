// Builds the notch app and wraps it in an app bundle at native/LockinNotch.app.
//
// The notch app is a Mac program written in Swift, so this only does anything
// on a Mac with the Swift toolchain. Everywhere else it steps aside: the timer
// and the `study` command work without it.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "notch");
const bundle = join(root, "native", "LockinNotch.app");

function skip(reason) {
	console.log(`notch app: skipped (${reason})`);
	// A bundle from an earlier build must not ship as if it were current.
	rmSync(bundle, { recursive: true, force: true });
	process.exit(0);
}

if (process.platform !== "darwin") skip("macOS only");
try {
	execFileSync("swift", ["--version"], { stdio: "ignore" });
} catch {
	skip("no Swift toolchain: install Xcode or its command line tools to get it");
}

const swift = (...args) =>
	execFileSync(
		"swift",
		["build", "--configuration", "release", "--package-path", source, ...args],
		{
			encoding: "utf8",
			stdio: ["ignore", "pipe", "inherit"],
		},
	);
process.stdout.write(swift());
const binary = join(swift("--show-bin-path").trim(), "LockinNotch");

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>dev.lockin.notch</string>
	<key>CFBundleName</key>
	<string>lockin</string>
	<key>CFBundleExecutable</key>
	<string>LockinNotch</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleShortVersionString</key>
	<string>${version}</string>
	<key>CFBundleVersion</key>
	<string>${version}</string>
	<key>LSMinimumSystemVersion</key>
	<string>14.0</string>
	<key>LSUIElement</key>
	<true/>
	<key>NSHighResolutionCapable</key>
	<true/>
</dict>
</plist>
`;

rmSync(bundle, { recursive: true, force: true });
mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
cpSync(binary, join(bundle, "Contents", "MacOS", "LockinNotch"));
writeFileSync(join(bundle, "Contents", "Info.plist"), plist);
// An ad hoc signature: no identity, but it seals the bundle so macOS will run it.
execFileSync("codesign", ["--force", "--sign", "-", bundle], { stdio: "inherit" });
console.log(`notch app: built ${bundle}`);
