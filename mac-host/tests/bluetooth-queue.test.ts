import {test, expect} from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

test.skipIf(process.platform !== 'darwin')('actual BLE bridge callbacks preserve frame ownership and recover from backpressure', () => {
  const source = fs.readFileSync(path.join(import.meta.dir,'../bluetooth-bridge/main.swift'),'utf8');
  // Compile the production bridge class against fake CoreBluetooth/IPC and a deterministic timer.
  const bridge = source.slice(source.indexOf('final class OmsBluetoothBridge:'),source.indexOf('\nsignal(SIGPIPE'))
    .replaceAll('private ', '').replaceAll('DispatchQueue.main','FakeQueue.main');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'oms-ble-queue-'));
  const swift = path.join(dir,'main.swift');
  fs.writeFileSync(swift, fs.readFileSync(path.join(import.meta.dir,'swift/BluetoothBridgeMocks.swift'),'utf8')+'\n'+bridge+'\n'+
    fs.readFileSync(path.join(import.meta.dir,'swift/BluetoothBridgeQueueCases.swift'),'utf8'));
  const bin=path.join(dir,'check');
  execFileSync('swiftc',[swift,'-o',bin],{timeout:45000});
  expect(execFileSync(bin,{encoding:'utf8',timeout:15000})).toContain('BLE_QUEUE_OK');
},60000);
