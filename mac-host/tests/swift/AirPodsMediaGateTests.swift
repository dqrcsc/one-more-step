import Foundation
final class Clock {
    var now: Double = 0
    var jobs: [(Double, () -> Void)] = []
    func schedule(_ delay: Double, _ job: @escaping () -> Void) { jobs.append((now+delay,job)) }
    func advance(_ amount: Double) {
        let target=now+amount
        while let next=jobs.enumerated().filter({$0.element.0 <= target}).min(by:{$0.element.0 < $1.element.0}) {
            jobs.remove(at:next.offset);now=next.element.0;next.element.1()
        }
        now=target
    }
}
@main struct Checks {
    static func main() {
        let clock=Clock();let gate=AirPodsMediaGate(schedule:clock.schedule)
        var claims=0, queries=0;var playing=false, eligible=true
        var decisions:[String]=[]
        let read:AirPodsMediaGate.ReadPlaying={ reply in queries+=1;reply(playing) }
        func observe(_ id:UInt32? = 1) {
            gate.observe(outputId:id,readPlaying:read,eligible:{eligible},decision:{decisions.append($0)},claim:{claims+=1})
        }
        // Screenshot/notification sounds and silent audio engines may keep the device running.
        for _ in 0..<6 {observe();clock.advance(0.35)}
        precondition(claims==0 && decisions.contains("not_playing"))
        // Media can start later without a new hardware rising edge.
        playing=true;observe();clock.advance(0.32)
        precondition(claims==1)
        observe();clock.advance(0.5);precondition(claims==1)
        playing=false;observe();playing=true;observe();clock.advance(0.32)
        precondition(claims==2)
        // Pause during debounce, output change, disable/sleep all reject delayed claims.
        playing=false;observe();playing=true;observe();playing=false;clock.advance(0.32)
        precondition(claims==2)
        playing=true;observe();observe(nil);clock.advance(0.32);precondition(claims==2)
        observe();eligible=false;clock.advance(0.32);precondition(claims==2)
        eligible=true;gate.invalidate();observe();gate.invalidate();clock.advance(0.32);precondition(claims==2)
        // No API, no callback, late callback, and duplicate callbacks never authorize a claim.
        gate.observe(outputId:1,readPlaying:nil,eligible:{true},decision:{decisions.append($0)},claim:{claims+=1})
        precondition(decisions.last=="media_state_unavailable")
        var pending:((Bool)->Void)?
        let delayed:AirPodsMediaGate.ReadPlaying={pending=$0}
        gate.observe(outputId:1,readPlaying:delayed,eligible:{true},decision:{decisions.append($0)},claim:{claims+=1})
        clock.advance(1.3);pending?(true);clock.advance(0.5)
        precondition(claims==2 && decisions.last=="media_probe_timeout")
        observe();clock.advance(0.32);precondition(claims==3)
        // Cooldown and an unavailable response cannot re-arm continuous playback.
        eligible=false;observe();eligible=true;observe();clock.advance(0.32)
        precondition(claims==3)
        gate.observe(outputId:1,readPlaying:delayed,eligible:{true},decision:{decisions.append($0)},claim:{claims+=1})
        clock.advance(1.3);observe();clock.advance(0.32);precondition(claims==3)
        // Duplicate provider callbacks can authorize only one handoff.
        gate.invalidate()
        let duplicate:AirPodsMediaGate.ReadPlaying={reply in reply(true);reply(true)}
        gate.observe(outputId:1,readPlaying:duplicate,eligible:{true},decision:{decisions.append($0)},claim:{claims+=1})
        clock.advance(0.32);precondition(claims==4)
        // Output identity changes while the second read is pending reject its late result.
        gate.invalidate()
        var reads=0
        let delayedSecond:AirPodsMediaGate.ReadPlaying={reply in
            reads+=1
            if reads==1 {reply(true)} else {pending=reply}
        }
        gate.observe(outputId:1,readPlaying:delayedSecond,eligible:{eligible},decision:{decisions.append($0)},claim:{claims+=1})
        clock.advance(0.32)
        playing=false;observe(2);pending?(true);clock.advance(0.5)
        precondition(claims==4)
        print("MEDIA_GATE_OK")
    }
}
