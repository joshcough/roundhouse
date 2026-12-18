import XCTest
import AVFoundation
@testable import BridgeChatDictation

/// Story #323 (code review 1): hands-free hands its held audio over inside `startDictationAudio`, before the recogniser has a
/// request or sink. Those buffers wait in the box and reach the first target first, in order; nothing is kept once stopped.
final class RequestBoxTests: XCTestCase {
    private func buffer(_ n: Int) -> AVAudioPCMBuffer {
        let b = AVAudioPCMBuffer(pcmFormat: AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)!, frameCapacity: 16)!
        b.frameLength = AVAudioFrameCount(n)
        return b
    }

    func testBuffersBeforeTheFirstTargetReachItFirstAndInOrder() {
        let box = RequestBox()
        let got = Got()
        box.hold()
        box.append(buffer(1)); box.append(buffer(2))
        box.set(sink: { got.add(Int($0.frameLength)) })
        box.append(buffer(3))
        XCTAssertEqual(got.all, [1, 2, 3])
    }

    func testNothingIsKeptWithoutAHoldOrAfterAStop() {
        let box = RequestBox()
        let got = Got()
        box.append(buffer(1))   // no hold: between segments, dropped as before
        box.hold(); box.append(buffer(2))
        box.set(nil)            // stopped: the held ones go
        box.append(buffer(3))
        box.set(sink: { got.add(Int($0.frameLength)) })
        XCTAssertEqual(got.all, [])
    }

    func testTheHoldIsBounded() {
        let box = RequestBox()
        let got = Got()
        box.hold()
        for _ in 0..<(RequestBox.pendingMax + 50) { box.append(buffer(1)) }
        box.set(sink: { got.add(Int($0.frameLength)) })
        XCTAssertEqual(got.all.count, RequestBox.pendingMax)
    }
}

private final class Got: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [Int] = []
    func add(_ n: Int) { lock.lock(); items.append(n); lock.unlock() }
    var all: [Int] { lock.lock(); defer { lock.unlock() }; return items }
}
