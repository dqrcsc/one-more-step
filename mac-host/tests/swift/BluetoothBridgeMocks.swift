import Foundation
let CHAR_MAC_INFO_UUID = "info", CHAR_FRAME_PIPE_UUID = "pipe", SERVICE_UUID = "service"
let CBAdvertisementDataServiceUUIDsKey = "service", CBAdvertisementDataLocalNameKey = "name"
protocol CBPeripheralManagerDelegate {}
enum CBState { case poweredOn, poweredOff, unauthorized, unsupported, unknown }
enum CBResult { case success, invalidOffset, requestNotSupported, insufficientAuthorization }
enum CBProperty { case read, notify, write, writeWithoutResponse }
enum CBPermission { case readable, writeable }
class CBCharacteristic { let uuid:String;init(_ uuid:String){self.uuid=uuid} }
class CBMutableCharacteristic:CBCharacteristic {
    init(type:String,properties:[CBProperty],value:Data?,permissions:[CBPermission]){super.init(type)}
}
class CBService {}
class CBMutableService:CBService {
    var characteristics:[CBMutableCharacteristic]?;init(type:String,primary:Bool){}
}
class CBCentral { let identifier:UUID;var maximumUpdateValueLength=20;init(){identifier=UUID()} }
class CBATTRequest {
    let central:CBCentral;let characteristic:CBCharacteristic;var offset=0;var value:Data?
    init(_ central:CBCentral,_ uuid:String,_ data:Data?=nil){self.central=central;characteristic=CBCharacteristic(uuid);value=data}
}
class CBPeripheralManager {
    var state=CBState.poweredOn;var blocked=false
    var sent:[(UUID,Data)]=[];var responses:[CBResult]=[]
    init(delegate:Any,queue:Any?){}
    func updateValue(_ data:Data,for characteristic:CBCharacteristic,onSubscribedCentrals:[CBCentral]?)->Bool {
        if blocked{return false};if let id=onSubscribedCentrals?.first?.identifier{sent.append((id,data))};return true
    }
    func respond(to request:CBATTRequest,withResult:CBResult){responses.append(withResult)}
    func stopAdvertising(){};func removeAllServices(){};func add(_ service:CBService){};func startAdvertising(_ info:[String:Any]){}
}
class FakeQueue {
    static let main=FakeQueue();var jobs:[()->Void]=[]
    func async(execute:@escaping ()->Void){execute()}
    func asyncAfter(deadline:DispatchTime,execute:@escaping ()->Void){jobs.append(execute)}
    func tick(){let batch=jobs;jobs=[];for job in batch{job()}}
}
class UnixSocketLineClient {
    var onConnected:(()->Void)?;var onDisconnected:(()->Void)?;var onMessage:(([String:Any])->Void)?
    var events:[[String:Any]]=[]
    func sendJson(_ value:[String:Any]){events.append(value)}
}
class MacAirPodsController {
    var autoSwitchEnabled=false,pauseOtherOnSwitch=false,phoneAirpodsConnected=false,phoneInCall=false
    var preferredMac:String?,phoneAirpodsMac:String?,phoneAirpodsName:String?
    init(ipc:UnixSocketLineClient){}
    func reportStatusIfNeeded(force:Bool){};func cancelAirpodsOperation(reqId:String?=nil){}
    func connectAirpodsToMac(targetMac:String?,reqId:String?,deadlineMs:Double?){}
    func releaseAirpodsFromMac(pauseMedia:Bool,targetMac:String?,reqId:String?,deadlineMs:Double?){}
    func suppressAutoGrab(durationMs:Int){};func reportAudioOutput(reqId:String){}
}

// Upstream sleep handling uses a private fake notification center; no host power actions.
class NSWorkspace {
    static let shared = NSWorkspace()
    static let willSleepNotification = Notification.Name("fixture.willSleep")
    static let didWakeNotification = Notification.Name("fixture.didWake")
    static let screensDidWakeNotification = Notification.Name("fixture.screensDidWake")
    let notificationCenter = NotificationCenter()
}
var fixtureDisplayAsleep: Int32 = 0
func CGMainDisplayID() -> UInt32 { 0 }
func CGDisplayIsAsleep(_ display: UInt32) -> Int32 { fixtureDisplayAsleep }
extension MacAirPodsController {
    func pauseForSleep() {}
    func resumeFromWake() {}
}
