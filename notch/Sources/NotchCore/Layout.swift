import CoreGraphics
import Foundation

/// The cut-out the panel grows from. On a screen without one it is a made-up
/// rectangle the height of the menu bar, so the panel looks the same there.
public struct NotchMetrics: Equatable, Sendable {
    public var width: CGFloat
    public var height: CGFloat
    /// False when the screen has no real notch to hide an idle window behind.
    public var hasNotch: Bool

    public init(width: CGFloat, height: CGFloat, hasNotch: Bool) {
        self.width = width
        self.height = height
        self.hasNotch = hasNotch
    }

    /// Stands in for a notch on screens that have none.
    public static func virtual(menuBarHeight: CGFloat) -> NotchMetrics {
        NotchMetrics(width: 180, height: max(24, menuBarHeight), hasNotch: false)
    }
}

/// Sizes and positions, in points. The window is always exactly the size of
/// the black shape, never bigger, so it can never sit invisibly over
/// something the pointer is trying to reach.
public enum Layout {
    /// How far the shape reaches past each side of the notch while collapsed.
    public static let ear: CGFloat = 72
    /// How far it reaches past each side while expanded.
    public static let wing: CGFloat = 90
    public static let padding: CGFloat = 20
    public static let minimumPanelWidth: CGFloat = 400

    public static let titleTop: CGFloat = 6
    public static let titleHeight: CGFloat = 48
    public static let barTop: CGFloat = 62
    public static let barHeight: CGFloat = 3
    public static let summaryTop: CGFloat = 76
    public static let lineHeight: CGFloat = 14
    public static let goalBarTop: CGFloat = 96
    public static let goalBarHeight: CGFloat = 2
    public static let musicTop: CGFloat = 114
    /// The album cover is a square this size, with the track beside it.
    public static let artSize: CGFloat = 36
    public static let songBarTop: CGFloat = 158
    public static let songBarHeight: CGFloat = 2
    public static let bottomPadding: CGFloat = 16

    public static func panelWidth(_ metrics: NotchMetrics) -> CGFloat {
        max(metrics.width + 2 * wing, minimumPanelWidth)
    }

    public static func size(for scene: Scene, metrics: NotchMetrics) -> CGSize {
        switch scene.mode {
        case .hidden:
            return CGSize(width: metrics.width, height: metrics.height)
        case .collapsed:
            return CGSize(width: metrics.width + 2 * ear, height: metrics.height)
        case .expanded:
            let bodyBottom =
                scene.music == nil ? goalBarTop + goalBarHeight : songBarTop + songBarHeight
            return CGSize(
                width: panelWidth(metrics), height: metrics.height + bodyBottom + bottomPadding)
        }
    }

    /// Where a window of `size` goes: hanging from the top edge of the
    /// screen, centred on the notch. Screen coordinates, origin bottom left.
    public static func frame(size: CGSize, screen: CGRect) -> CGRect {
        CGRect(
            x: (screen.midX - size.width / 2).rounded(),
            y: screen.maxY - size.height,
            width: size.width,
            height: size.height)
    }
}
