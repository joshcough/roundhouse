#if canImport(UIKit)
import SwiftUI
import UIKit

/// Puts a menu on the screen: in a window of its own over the app's (over its sheets too), so nothing under it is touched, moved or told.
/// One menu at a time. The app's window gets the keyboard back before the picked row's action runs, so that action may open a sheet.
@MainActor final class ChatMenuPresenter {
    static let shared = ChatMenuPresenter()
    var isOpen: Bool { model != nil }

    private(set) var model: ChatMenuModel?
    private var window: MenuWindow?
    private weak var keyBefore: UIWindow?
    private var keyboard: CGRect = .zero
    private var watching: [NSObjectProtocol] = []
    private var closed: (() -> Void)?

    private init() {
        let c = NotificationCenter.default
        watching = [
            c.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] n in
                let f = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect) ?? .zero
                MainActor.assumeIsolated { self?.keyboard = f }
            },
            c.addObserver(forName: UIResponder.keyboardDidHideNotification, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.keyboard = .zero } },
            c.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.close() } },
        ]
    }

    /// `ring`: around the thing the menu is about, when no button says so: it stays bright, with a ring, while the rest is dimmed; `finger`:
    /// where it was held. `button`: what the menu hangs from else. All in `source`'s window. `textSize`: the button's own. An empty menu does not open. `closed` runs when it is gone, picked or not.
    func open(from source: UIView, button: CGRect, ring: CGRect? = nil, finger: CGPoint? = nil, trailing: Bool = false, textSize: DynamicTypeSize, closed: (() -> Void)? = nil, content: @escaping () -> [ChatMenuItem]) {
        guard model == nil, let under = source.window, let scene = under.windowScene else { return }
        let m = ChatMenuModel(content: content)
        guard !m.lines.isEmpty else { return }
        let area = under.bounds.inset(by: under.safeAreaInsets)
        var bounds = area.insetBy(dx: 8, dy: 6)
        let keys = under.convert(keyboard, from: nil).intersection(under.bounds)
        let typing = keys.height > 120
        if typing { bounds.size.height = max(120, min(bounds.maxY, keys.minY - 6) - bounds.minY) }
        let scale = TextSize.scaled(100, for: textSize) / 100

        let w = MenuWindow(windowScene: scene)
        w.windowLevel = UIWindow.Level(max(under.windowLevel.rawValue, UIWindow.Level.normal.rawValue) + 1)
        w.backgroundColor = .clear
        w.overrideUserInterfaceStyle = .dark
        w.accessibilityViewIsModal = true
        w.rootViewController = MenuController(model: m, size: under.bounds.size, status: scene.statusBarManager,
                                              root: AnyView(ChatMenuLayer(model: m, button: button, ring: ring, finger: finger, trailing: trailing, bounds: bounds, scale: scale)))
        m.onClose = { [weak self] action in self?.close(then: action) }
        model = m; window = w; self.closed = closed
        if typing { w.isHidden = false }   // the on-screen keyboard stays up, as under a system menu
        else {
            keyBefore = scene.keyWindow ?? under
            w.makeKeyAndVisible()
            w.rootViewController?.becomeFirstResponder()
        }
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    func close() { close(then: nil) }

    private func close(then action: (() -> Void)?) {
        guard let w = window else { return }
        window = nil; model?.onClose = nil; model = nil
        w.isUserInteractionEnabled = false
        w.accessibilityElementsHidden = true
        w.rootViewController?.resignFirstResponder()
        keyBefore?.makeKey(); keyBefore = nil
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.1, animations: { w.alpha = 0 }) { _ in w.isHidden = true; w.rootViewController = nil }
        let after = closed; closed = nil
        DispatchQueue.main.async { action?(); after?() }
    }
}

private final class MenuWindow: UIWindow {}

/// Holds the menu and hears the keyboard: arrows, Return, Space, Escape, Home, End, and letters to find a row.
private final class MenuController: UIHostingController<AnyView> {
    let model: ChatMenuModel
    let size: CGSize
    let hidesStatus: Bool, statusStyle: UIStatusBarStyle

    init(model: ChatMenuModel, size: CGSize, status: UIStatusBarManager?, root: AnyView) {
        self.model = model; self.size = size
        hidesStatus = status?.isStatusBarHidden ?? false; statusStyle = status?.statusBarStyle ?? .lightContent
        super.init(rootView: root)
        view.backgroundColor = .clear
        safeAreaRegions = []
        view.addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hover(_:))))
    }
    @objc private func hover(_ g: UIHoverGestureRecognizer) {
        model.point(at: g.state == .began || g.state == .changed ? g.location(in: nil) : nil)
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("not used") }

    override var canBecomeFirstResponder: Bool { true }
    override var prefersStatusBarHidden: Bool { hidesStatus }
    override var preferredStatusBarStyle: UIStatusBarStyle { statusStyle }
    override func accessibilityPerformEscape() -> Bool { model.close(); return true }
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // turned, or the split moved: its button is somewhere else now
        if abs(view.bounds.width - size.width) > 1 || abs(view.bounds.height - size.height) > 1 { DispatchQueue.main.async { [model] in model.close() } }
    }

    override var keyCommands: [UIKeyCommand]? {
        [UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow, UIKeyCommand.inputLeftArrow, UIKeyCommand.inputRightArrow, UIKeyCommand.inputEscape,
         UIKeyCommand.inputHome, UIKeyCommand.inputEnd, "\r", " "].map {
            let c = UIKeyCommand(input: $0, modifierFlags: [], action: #selector(key(_:)))
            c.wantsPriorityOverSystemBehavior = true
            return c
        }
    }
    @objc private func key(_ c: UIKeyCommand) {
        switch c.input {
        case UIKeyCommand.inputUpArrow: model.move(-1)
        case UIKeyCommand.inputDownArrow: model.move(1)
        case UIKeyCommand.inputLeftArrow: model.foldLit()
        case UIKeyCommand.inputRightArrow: model.unfoldLit()
        case UIKeyCommand.inputHome: model.moveToEnd(false)
        case UIKeyCommand.inputEnd: model.moveToEnd(true)
        case UIKeyCommand.inputEscape: model.close()
        default: model.pickLit()
        }
    }
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        // a key a command took does not come here
        if presses.contains(where: { [.keyboardReturnOrEnter, .keypadEnter, .keyboardSpacebar].contains($0.key?.keyCode) }) { model.pickLit(); return }
        let letters = presses.compactMap(\.key).filter { $0.modifierFlags.isDisjoint(with: [.command, .control, .alternate]) }.map(\.characters)
            .filter { $0.count == 1 && $0.rangeOfCharacter(from: .alphanumerics) != nil }
        if letters.isEmpty { super.pressesBegan(presses, with: event) } else { letters.forEach { model.type($0) } }
    }
}

/// Lies over a menu's button or a held thing, lets every touch through, and does the two things SwiftUI cannot: a hold that opens the menu
/// and goes on as a drag over its rows, and a right-click. The hold ends whatever else that finger had begun (a button under it does not
/// fire on lifting).
final class ChatMenuProbe: UIView, UIGestureRecognizerDelegate {
    enum Use { case button, held }
    var use = Use.button
    var active = true, trailing = false
    var content: () -> [ChatMenuItem] = { [] }
    var closed: (() -> Void)?
    /// The row this is a part of (`chatMenuRow`): the ring goes around all of it.
    var mark: ChatMenuMark?
    /// The text size around the button: the chat has its own setting.
    var textSize = DynamicTypeSize.large

    private var asking = false
    private weak var touch: UITouch?
    private var pressedAt: CGPoint = .zero, dragged = false, mine = false
    private lazy var hold: UILongPressGestureRecognizer = {
        let g = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
        g.delegate = self
        return g
    }()
    private lazy var right: UITapGestureRecognizer = {
        let g = UITapGestureRecognizer(target: self, action: #selector(rightClick(_:)))
        g.buttonMaskRequired = .secondary
        g.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.indirectPointer.rawValue)]
        g.delegate = self
        return g
    }()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear; isAccessibilityElement = false; accessibilityElementsHidden = true
        _ = ChatMenuPresenter.shared   // it follows the keyboard from now on
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError("not used") }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? { asking && bounds.contains(point) ? self : nil }

    override func willMove(toWindow new: UIWindow?) {
        super.willMove(toWindow: new)
        for g in [hold, right] as [UIGestureRecognizer] {
            g.view?.removeGestureRecognizer(g)
            new?.addGestureRecognizer(g)   // the window: a SwiftUI button has no view of its own to put it on
        }
    }

    func open(at finger: CGPoint? = nil) {
        guard let w = window else { return }
        let f = convert(bounds, to: w)
        var ring: CGRect?
        if use == .held {
            let row = mark?.view.flatMap { $0.window === w ? $0 : nil }
            ring = ChatMenuPlacement.ring(held: row.map { $0.convert($0.bounds, to: w) } ?? f, wholeRow: row != nil, visible: shownPart(of: w))
        }
        ChatMenuPresenter.shared.open(from: self, button: f, ring: ring, finger: finger, trailing: trailing, textSize: textSize, closed: closed, content: content)
    }

    /// The part of the window its list shows: what is scrolled under a header or the list's end is not ringed.
    private func shownPart(of w: UIWindow) -> CGRect {
        var r = w.bounds, v = superview
        while let u = v, u !== w {
            if u is UIScrollView { r = r.intersection(u.convert(u.bounds, to: w)) }
            v = u.superview
        }
        return r
    }

    // only a touch on this button, and only when nothing (a window of the app, a panel, a sheet) lies over it here
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard active, let w = window, !ChatMenuPresenter.shared.isOpen, bounds.contains(touch.location(in: self)) else { return false }
        if g === right, use == .button { return false }
        hold.minimumPressDuration = use == .button ? 0.25 : 0.45
        asking = true; defer { asking = false }
        guard w.hitTest(touch.location(in: w), with: nil) === self else { return false }
        self.touch = touch
        return true
    }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    @objc private func held(_ g: UILongPressGestureRecognizer) {
        guard let w = window else { return }
        let p = g.location(in: w)
        switch g.state {
        case .began:
            mine = false
            guard !ChatMenuPresenter.shared.isOpen else { return }
            open(at: p)
            guard ChatMenuPresenter.shared.isOpen else { return }
            mine = true; pressedAt = p; dragged = false
            endOthers(but: g)
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .changed:
            guard mine else { return }
            if !dragged, hypot(p.x - pressedAt.x, p.y - pressedAt.y) < 12 { return }
            dragged = true
            ChatMenuPresenter.shared.model?.drag(to: p)
        case .ended:
            if mine, dragged { ChatMenuPresenter.shared.model?.release() }
            mine = false
        default: mine = false
        }
    }
    /// What else follows this finger (SwiftUI's buttons and taps are recognizers too) is told that it was cancelled.
    private func endOthers(but g: UIGestureRecognizer) {
        for o in touch?.gestureRecognizers ?? [] where o !== g && o.isEnabled { o.isEnabled = false; o.isEnabled = true }
    }
    @objc private func rightClick(_ g: UITapGestureRecognizer) { if let w = window { open(at: g.location(in: w)) } }
}
#endif
