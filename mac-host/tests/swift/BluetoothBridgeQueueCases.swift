let ipc=UnixSocketLineClient()
let bridge=OmsBluetoothBridge(ipc:ipc,initialMacInfo:"{}")
bridge.setupServiceAndAdvertise()
let peripheral=bridge.peripheralManager!
let a=CBCentral(), b=CBCentral()
let pipe=CBCharacteristic(CHAR_FRAME_PIPE_UUID),info=CBCharacteristic(CHAR_MAC_INFO_UUID)
bridge.peripheralManager(peripheral,central:a,didSubscribeTo:pipe)
peripheral.blocked=true
let frame=Data(repeating:7,count:61)
bridge.notifyFrameToPhone(frame)
bridge.peripheralManager(peripheral,didReceiveRead:CBATTRequest(b,CHAR_MAC_INFO_UUID))
FakeQueue.main.tick()
peripheral.blocked=false
bridge.peripheralManagerIsReady(toUpdateSubscribers:peripheral)
precondition(peripheral.sent.allSatisfy{$0.0 == a.identifier},"metadata read redirected active frames")
precondition(peripheral.sent.reduce(Data()){$0+$1.1} == frame,"frame truncated")

// Subscribing/unsubscribing the metadata characteristic cannot reset a pipe session.
peripheral.sent=[];peripheral.blocked=true
bridge.notifyFrameToPhone(frame)
bridge.peripheralManager(peripheral,central:b,didSubscribeTo:info)
bridge.peripheralManager(peripheral,central:b,didUnsubscribeFrom:info)
peripheral.blocked=false
bridge.peripheralManagerIsReady(toUpdateSubscribers:peripheral)
precondition(peripheral.sent.reduce(Data()){$0+$1.1} == frame,"info subscription dropped pipe frames")

// Replacing the pipe invalidates A's backlog, then stale A writes/unsubscribe cannot affect B.
peripheral.sent=[];peripheral.blocked=true
bridge.notifyFrameToPhone(frame)
bridge.peripheralManager(peripheral,central:b,didSubscribeTo:pipe)
let before=ipc.events.count
bridge.peripheralManager(peripheral,didReceiveWrite:[CBATTRequest(a,CHAR_FRAME_PIPE_UUID,Data([1,2]))])
precondition(ipc.events.count == before,"stale A write entered B session")
bridge.peripheralManager(peripheral,central:a,didUnsubscribeFrom:pipe)
peripheral.blocked=false
bridge.notifyFrameToPhone(Data([99]))
FakeQueue.main.tick()
precondition(peripheral.sent.count == 1 && peripheral.sent[0].0 == b.identifier && peripheral.sent[0].1 == Data([99]))

// Repeated arrivals keep one retry timer; a stalled owner is disconnected; new subscription recovers.
FakeQueue.main.tick();peripheral.blocked=true
for _ in 0..<100{bridge.notifyFrameToPhone(Data([8]))}
precondition(FakeQueue.main.jobs.count == 1,"retry timers multiplied")
for _ in 0..<76{FakeQueue.main.tick()}
precondition((ipc.events.last?["type"] as? String) == "central_disconnected")
bridge.peripheralManager(peripheral,central:b,didSubscribeTo:pipe)
peripheral.blocked=false;peripheral.sent=[]
bridge.notifyFrameToPhone(Data([55]))
precondition(peripheral.sent.count == 1 && peripheral.sent[0].1 == Data([55]))

// A whole oversized frame is rejected with an explicit disconnect, not partial AEAD slices.
peripheral.blocked=true
bridge.notifyFrameToPhone(Data(repeating:1,count:20*16385))
precondition((ipc.events.last?["type"] as? String) == "central_disconnected")
bridge.peripheralManager(peripheral,central:a,didSubscribeTo:pipe)
peripheral.blocked=false;peripheral.sent=[]
bridge.notifyFrameToPhone(Data([22]))
FakeQueue.main.tick()
precondition(peripheral.sent.count == 1 && peripheral.sent[0].1 == Data([22]))
// Sleep must also invalidate pre-sleep callbacks; DarkWake keeps the bridge paused.
peripheral.blocked=true
bridge.notifyFrameToPhone(Data([33]))
let beforeSleepGeneration = bridge.drainGeneration
bridge.handleSystemWillSleep()
precondition(bridge.drainGeneration != beforeSleepGeneration)
fixtureDisplayAsleep=1
bridge.handleSystemDidWake()
precondition(bridge.systemSleeping)
bridge.handleScreensDidWake()
precondition(!bridge.systemSleeping)
bridge.peripheralManager(peripheral,central:b,didSubscribeTo:pipe)
peripheral.blocked=false;peripheral.sent=[]
bridge.notifyFrameToPhone(Data([44]))
FakeQueue.main.tick()
precondition(peripheral.sent.count == 1 && peripheral.sent[0].1 == Data([44]))
print("BLE_QUEUE_OK")
