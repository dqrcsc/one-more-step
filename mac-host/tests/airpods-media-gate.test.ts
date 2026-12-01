import {test,expect} from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

test.skipIf(process.platform!=='darwin')('AirPods automatic handoff requires sustained media, not screenshot sounds or stale callbacks',()=>{
  const root=path.resolve(import.meta.dir,'..');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'oms-media-gate-'));
  const binary=path.join(dir,'check');
  execFileSync('swiftc',[path.join(root,'bluetooth-bridge/AirPodsMediaGate.swift'),
    path.join(root,'tests/swift/AirPodsMediaGateTests.swift'),'-o',binary],{timeout:45000});
  expect(execFileSync(binary,{encoding:'utf8',timeout:10000})).toContain('MEDIA_GATE_OK');
},60000);
