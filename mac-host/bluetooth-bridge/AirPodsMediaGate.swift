import Foundation

/// Hardware I/O also runs for screenshots, notification sounds and silent clients.
/// Only a fresh, sustained Now Playing transition can authorize automatic handoff.
final class AirPodsMediaGate {
    typealias ReadPlaying = (@escaping (Bool) -> Void) -> Void
    typealias Schedule = (TimeInterval, @escaping () -> Void) -> Void
    private let schedule: Schedule
    private var generation: UInt = 0
    private var output: UInt32?
    private var inFlight = false
    private var wasPlaying = false

    init(schedule: @escaping Schedule = { delay, action in
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: action)
    }) { self.schedule = schedule }

    func invalidate() {
        generation &+= 1
        output = nil
        inFlight = false
        wasPlaying = false
    }

    func observe(outputId: UInt32?, readPlaying: ReadPlaying?,
                 eligible: @escaping () -> Bool,
                 decision: @escaping (String) -> Void,
                 claim: @escaping () -> Void) {
        guard let id = outputId else { invalidate(); return }
        if output != id { invalidate(); output = id }
        guard eligible() else {
            // A handoff cooldown must not turn continuous playback into another start.
            generation &+= 1
            inFlight = false
            return
        }
        guard !inFlight else { return }
        guard let read = readPlaying else { decision("media_state_unavailable"); return }
        inFlight = true
        generation &+= 1
        let ticket = generation
        let valid = { [weak self] in self?.generation == ticket && eligible() }
        let finish: (Bool, String, Bool) -> Void = { [weak self] playing, reason, shouldClaim in
            guard let self = self, self.generation == ticket else { return }
            self.generation &+= 1
            self.inFlight = false
            self.wasPlaying = playing
            decision(reason)
            if shouldClaim { claim() }
        }
        // Missing/late private-framework callbacks fail closed and cannot block later probes.
        let previousPlaying = wasPlaying
        schedule(1.2) { finish(previousPlaying, "media_probe_timeout", false) }
        read { [weak self] playing in
            guard let self = self, self.generation == ticket else { return }
            guard valid() else { finish(previousPlaying, "state_changed", false); return }
            guard playing else { finish(false, "not_playing", false); return }
            guard !self.wasPlaying else { finish(true, "already_playing", false); return }
            self.schedule(0.32) {
                guard valid() else { finish(previousPlaying, "state_changed", false); return }
                read { confirmed in
                    guard valid() else { finish(previousPlaying, "state_changed", false); return }
                    finish(confirmed, confirmed ? "confirmed_media_started" : "media_stopped", confirmed)
                }
            }
        }
    }
}
