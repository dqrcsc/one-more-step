import { test, expect } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MobileMemoryMirror } from '../src/memory/mobile-memory-mirror.js';
import { InboxManager } from '../src/inbox/inbox-manager.js';
import { OmsDaemon } from '../src/daemon/oms-daemon.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oms-1127-'));
const payload = { itemId: 'old-reservation', kind: 'chat_highlight' as const, title: 'Fixture',
  slugHint: 'fixture', markdownContent: 'fixture body', createdAtMs: 1795000000000 };
function fixture() {
  const home = tmp();
  const vault = path.join(home, 'vault');
  const mirror = new MobileMemoryMirror({ omsHomeDir: home, vaultRootOverride: vault });
  return {home, vault, mirror, db:(mirror as any).db};
}

for (const completed of [false, true]) {
  test(`v3.6.4 ${completed ? 'completed' : 'unfinished'} promotion survives upgrade and later timestamp changes`, () => {
    const {mirror, vault, db} = fixture();
    try {
      const note = path.join(vault, '00_Inbox', 'MobileHighlights', 'reserved.md');
      const oldDigest = crypto.createHash('sha256').update(JSON.stringify([vault,payload.kind,payload.title,
        payload.slugHint,payload.markdownContent,payload.createdAtMs,'',''])).digest('hex');
      db.query('INSERT INTO vault_promotions VALUES(?,?,?)').run(payload.itemId,oldDigest,JSON.stringify({ok:true,savedNotePath:note}));
      if(completed) {fs.mkdirSync(path.dirname(note),{recursive:true});fs.writeFileSync(note,payload.markdownContent+'\n');}
      expect(mirror.promoteToVault(payload).savedNotePath).toBe(note);
      expect(fs.readFileSync(note,'utf8')).toBe(payload.markdownContent+'\n');
      expect(mirror.promoteToVault({...payload,createdAtMs:payload.createdAtMs+86400000}).savedNotePath).toBe(note);
      expect(()=>mirror.promoteToVault({...payload,markdownContent:'different'})).toThrow('different content');
      fs.writeFileSync(note,'user edit');
      expect(()=>mirror.promoteToVault(payload)).toThrow('modified');
      expect(fs.readFileSync(note,'utf8')).toBe('user edit');
    } finally {db.close();}
  });
}

test('all malformed promotion fields fail before reservations or vault writes; disk failures remain retryable', () => {
  const {mirror,vault,db}=fixture();
  try {
    const invalid = [null,{}, {...payload,itemId:42}, {...payload,createdAtMs:1e30}, {...payload,createdAtMs:'today'},
      {...payload,createdAtMs:NaN}, {...payload,markdownContent:{}}, {...payload,title:[]}, {...payload,kind:'unknown'},
      {...payload,slugHint:{}}, {...payload,imageFileName:1}, {...payload,jpegBase64:'not base64!!!'},
      {...payload,jpegBase64:'YQ='.repeat(5)}, {...payload,jpegBase64:Buffer.alloc(4*1024*1024+1).toString('base64')}];
    for(const p of invalid) {
      let error:any;
      try {mirror.promoteToVault(p as any);} catch(e){error=e;}
      expect(error?.code).toBe(-32602);
    }
    expect(db.query('SELECT count(*) AS n FROM vault_promotions').get().n).toBe(0);
    expect(fs.existsSync(vault)).toBe(false);
    fs.writeFileSync(vault,'blocking file');
    let error:any;try {mirror.promoteToVault(payload);}catch(e){error=e;}
    expect(error).toBeDefined();expect(error.code).not.toBe(-32602);
  }finally {db.close();}
});

test('malformed promotion maps to permanent RPC rejection, not a retryable server error', async () => {
  const daemon = new OmsDaemon(tmp());
  try {
    for(const change of [{itemId:42},{createdAtMs:1e30},{markdownContent:{bad:true}}]) {
      const response:any = await new Promise(resolve=>daemon.session.emit('phoneRequest',
        {method:'memory.promote_vault',params:{...payload,...change}},resolve,{tier:'LAN_WS',connectionId:'fixture'}));
      expect(response.error?.code).toBe(-32602);
    }
  } finally {await daemon.stop();}
});

test('OTP distinct brands with identical suffix and digits are independent inside and outside burst window', () => {
  const inbox = new InboxManager(tmp());
  const first = {clientItemId:crypto.randomUUID(),intentTag:'sms_otp' as const,otpCode:'192268',otpSender:'飞书',
    sourceApp:'com.android.mms',textContent:'【飞书】验证码：192268，5分钟内有效。',createdAtMs:Date.now()-180000};
  inbox.storeSubmittedItem(first,()=>undefined);
  for(const elapsed of [1000,180000]) {
    expect(inbox.findRecentDuplicateOtp({...first,clientItemId:crypto.randomUUID(),otpSender:'小红书',
      textContent:'【小红书】验证码：192268，5分钟内有效。',createdAtMs:first.createdAtMs+elapsed})).toBeUndefined();
  }
  expect(inbox.findRecentDuplicateOtp({...first,clientItemId:crypto.randomUUID(),otpSender:undefined,
    textContent:'…验证码：192268，5分钟内有效。',createdAtMs:first.createdAtMs+180000})).toBeDefined();
});
