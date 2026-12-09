'use strict';

const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');

const store = {};
const notifications = [];

global.$prefs = {
  valueForKey: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
  setValueForKey: (v, k) => {
    store[k] = String(v);
    return true;
  },
};
global.$notify = (title, sub, body) => {
  notifications.push({ title, sub, body });
};
global.$done = () => {};

const bj = require('../bj10086.js');
bj.CONF.delayScale = 0;

function testPrefsCompatibility() {
  bj.pset('test_key_v1', 'hello_qx');
  assert.strictEqual(bj.pget('test_key_v1'), 'hello_qx');

  const saved = global.$prefs;
  global.$prefs = {
    getValueForKey: (k) => (k === 'legacy' ? 'legacy_val' : null),
  };
  assert.strictEqual(bj.pget('legacy'), 'legacy_val');
  global.$prefs = saved;
  console.log('[PASS] pget supports both $prefs.valueForKey and $prefs.getValueForKey');
}

function testZsyCryptoCrossVerify() {
  const fixedKey = '0123456789abcdef';
  const token = '00000000-0000-0000-0000-000000000001';
  const plaintexts = [
    `ActSignZsy2026,${token}`,
    `ActSignZsy2026,${token},zsy`,
  ];

  for (const pt of plaintexts) {
    const hdrs = bj.zsyHeaders(pt, fixedKey);
    const pyCipher = execFileSync(
      'python',
      [
        '-c',
        'import sys, bj10086_checkin as m; print(m.encrypt_aes_ecb(sys.argv[1], sys.argv[2]))',
        pt,
        fixedKey,
      ],
      { cwd: __dirname, encoding: 'utf8' }
    ).trim();
    assert.strictEqual(hdrs.sign, pyCipher, `AES mismatch for ${pt}`);
    assert.strictEqual(hdrs.leaf.length, 88);
    const leafBuf = Buffer.from(hdrs.leaf, 'base64');
    assert.strictEqual(leafBuf.length, 64);
    let c = 0n;
    for (const b of leafBuf) c = (c << 8n) | BigInt(b);
    assert.ok(c > 0n && c < bj.ZSY_RSA_N, 'leaf RSA ciphertext out of range');
  }
  console.log('[PASS] zsyHeaders AES-128-ECB matches Python byte-for-byte & RSA-512 leaf valid');
}

function testCocEncryptRegression() {
  const res = bj.cocEncrypt({ activityId: '16096', provinceCode: '100' });
  assert.ok(res.cocEnContent && res.cocEnContent.length > 0);
  assert.strictEqual(res.cocAurora.length, 344);
  assert.strictEqual(Buffer.from(res.cocAurora, 'base64').length, 256);
  console.log('[PASS] cocEncrypt (2048-bit RSA + AES-128-ECB) works with zero regression');
}

function testHookCapture() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  global.$request = {
    url: 'https://h5.bj.10086.cn/ActivityUnifyLogin/uniTokenValidateH5?token=YZsidssolg_dummy',
  };
  global.$response = {
    body: JSON.stringify({
      result: 0,
      token: '11111111-2222-3333-4444-555555555555',
      misdnmask: '138****0000',
    }),
  };
  bj.hookMain();
  assert.strictEqual(store.bj10086_token, '11111111-2222-3333-4444-555555555555');
  assert.strictEqual(store.bj10086_pending, '1');
  assert.strictEqual(notifications.length, 1);

  delete global.$response;
  global.$request = {
    url: 'https://h5.bj.10086.cn/ActSignIn2023/doPrize/JT/ActSignIn2023JT?token=11111111-2222-3333-4444-555555555555&type=sign&constid=dummyConst999&transactionid=123',
  };
  bj.hookMain();
  assert.strictEqual(store.bj10086_constid, 'dummyConst999');

  delete global.$request;
  console.log('[PASS] hookMain captures uniTokenValidateH5 token and doPrize constid');
}

async function testCheckinFlowEndToEnd() {
  for (const k of Object.keys(store)) delete store[k];
  store.bj10086_token = '11111111-2222-3333-4444-555555555555';
  store.bj10086_constid = 'dummyConst999';
  store.bj10086_claim_monthly = 'true';
  store.bj10086_claim_flip = 'true';

  const calls = [];
  global.$task = {
    fetch: async ({ url, headers }) => {
      calls.push({ url, headers });
      if (url.includes('/ActSignIn2023/getSignIn/')) {
        return { body: JSON.stringify({ result: 0, isSignIn: false, misdnmask: '138****0000' }) };
      }
      if (url.includes('/ActSignIn2023/doPrize/')) {
        return {
          body: JSON.stringify({
            result: 0,
            misdnmask: '138****0000',
            prizelist: [{ prizeDesc: '50MB流量', prizeType: 1 }],
          }),
        };
      }
      if (url.includes('/zsy/getActivityMain/')) {
        assert.ok(headers.leaf && headers.sign, 'Missing zsy headers');
        return { body: JSON.stringify({ result: 0, remainNum: 1 }) };
      }
      if (url.includes('/zsy/customPrize/')) {
        assert.ok(headers.leaf && headers.sign, 'Missing zsy headers');
        return {
          body: JSON.stringify({
            result: '0',
            prizelist: [{ prizeDesc: '中石油加油满减券', prizeType: 23 }],
          }),
        };
      }
      if (url.includes('/queryTjlb7DayInfo/')) {
        return { body: JSON.stringify({ result: 0, lb7DayList: [{ status: 1 }] }) };
      }
      if (url.includes('/ActSignIn2023/customPrize/') && url.includes('type=tjlb7')) {
        return {
          body: JSON.stringify({
            result: 0,
            prizelist: [{ prizeDesc: '100MB流量', prizeType: 1 }],
          }),
        };
      }
      if (url.includes('/queryTjlbInfo/')) {
        return { body: JSON.stringify({ result: 0, signFullStatus: 1 }) };
      }
      if (url.includes('/ActSignIn2023/customPrize/') && url.includes('type=signFull')) {
        return {
          body: JSON.stringify({
            result: 0,
            prizelist: [{ prizeDesc: '200MB满月礼', prizeType: 1 }],
          }),
        };
      }
      if (url.includes('/ContinuousSignIn/getActivityMain/')) {
        return {
          body: JSON.stringify({
            result: 0,
            list: [{ month: 8, signStatus: 1, signPrize: '1GB', prizeStatus: 0 }],
          }),
        };
      }
      if (url.includes('/ContinuousSignIn/customPrize/')) {
        return {
          body: JSON.stringify({
            result: 0,
            prizelist: [{ prizeDesc: '1GB流量', prizeType: 1 }],
          }),
        };
      }
      if (url.includes('/ActSignintoflip/queryStatus/')) {
        return { body: JSON.stringify({ result: 0, count: 1 }) };
      }
      if (url.includes('/ActSignintoflip/doPrize/')) {
        return {
          body: JSON.stringify({
            result: 0,
            prizelist: [{ prizeDesc: '30MB流量', prizeType: 1 }],
          }),
        };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  const lines = [];
  await bj.checkinFlow(lines);
  const joined = lines.join('\n');
  assert.ok(joined.includes('50MB流量'), 'Missing daily checkin prize');
  assert.ok(joined.includes('中石油加油满减券'), 'Missing zsy prize');
  assert.ok(joined.includes('100MB流量'), 'Missing tjlb7 prize');
  assert.ok(joined.includes('200MB满月礼'), 'Missing signFull prize');
  assert.ok(joined.includes('1GB流量'), 'Missing monthly prize');
  assert.ok(joined.includes('30MB流量'), 'Missing flip prize');
  assert.strictEqual(calls.length, 12);
  console.log('[PASS] checkinFlow end-to-end executes all 6 reward stages cleanly');
}

async function testCronMainAlwaysRuns() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  const d = new Date();
  const today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

  store.bj10086_token = '11111111-2222-3333-4444-555555555555';
  store.bj10086_pending = '';
  store.bj10086_lastDaily = today;
  store.bj10086_lastRun = String(Date.now());

  let fetchCalls = 0;
  let doneCalled = false;
  global.$done = () => { doneCalled = true; };
  global.$task = {
    fetch: async ({ url }) => {
      fetchCalls++;
      if (url.includes('/ActSignIn2023/getSignIn/')) {
        return {
          body: JSON.stringify({
            result: 0,
            isSignIn: true,
            misdnmask: '138****0000',
            signInList: [{ signInDate: today, signInPrize: '50MB流量' }],
          }),
        };
      }
      if (url.includes('/zsy/getActivityMain/')) return { body: JSON.stringify({ result: 0, remainNum: 0 }) };
      if (url.includes('/queryTjlb7DayInfo/')) return { body: JSON.stringify({ result: 0, lb7DayList: [] }) };
      if (url.includes('/queryTjlbInfo/')) return { body: JSON.stringify({ result: 0, signFullStatus: 0 }) };
      if (url.includes('/ContinuousSignIn/getActivityMain/')) return { body: JSON.stringify({ result: 0, list: [] }) };
      if (url.includes('/ActSignintoflip/queryStatus/')) return { body: JSON.stringify({ result: 0, count: 0 }) };
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await bj.cronMain();
  assert.ok(fetchCalls >= 1, 'cronMain silently skipped without calling checkinFlow');
  assert.ok(doneCalled, 'cronMain did not call $done()');
  assert.strictEqual(notifications.length, 1, 'cronMain did not emit notification');
  assert.ok(notifications[0].body.includes('今日已完成'), 'Missing checkin status in notification');
  console.log('[PASS] cronMain always runs even when lastDaily=today and lastRun=now');
}

async function testMultiAccountHookAndCron() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  // Capture account 1
  global.$request = { url: 'https://h5.bj.10086.cn/ActivityUnifyLogin/uniTokenValidateH5?token=sso1' };
  global.$response = {
    body: JSON.stringify({
      result: 0,
      token: '11111111-1111-1111-1111-111111111111',
      misdnmask: '138****0001',
    }),
  };
  bj.hookMain();

  // Switch account in App and capture account 2
  global.$response = {
    body: JSON.stringify({
      result: 0,
      token: '22222222-2222-2222-2222-222222222222',
      misdnmask: '139****0002',
    }),
  };
  bj.hookMain();
  delete global.$request;
  delete global.$response;

  const saved = bj.loadAccounts();
  assert.strictEqual(saved.length, 2, 'Should keep both accounts without overwriting');
  assert.strictEqual(saved[0].mask, '138****0001');
  assert.strictEqual(saved[1].mask, '139****0002');
  assert.strictEqual(notifications.length, 2);
  assert.ok(notifications[1].sub.includes('共 2 个账号'));

  notifications.length = 0;
  global.$task = {
    fetch: async ({ url }) => {
      const isAcc2 = url.includes('22222222-2222-2222-2222-222222222222');
      if (isAcc2 && url.includes('/ActSignIn2023/getSignIn/')) {
        return { body: JSON.stringify({ result: -99999, errmsg: 'token过期' }) };
      }
      if (url.includes('/ActSignIn2023/getSignIn/')) {
        return { body: JSON.stringify({ result: 0, isSignIn: false, misdnmask: '138****0001' }) };
      }
      if (url.includes('/ActSignIn2023/doPrize/')) {
        return { body: JSON.stringify({ result: 0, misdnmask: '138****0001', prizelist: [{ prizeDesc: '50MB', prizeType: 1 }] }) };
      }
      if (url.includes('/zsy/getActivityMain/')) return { body: JSON.stringify({ result: 0, remainNum: 0 }) };
      if (url.includes('/queryTjlb7DayInfo/')) return { body: JSON.stringify({ result: 0, lb7DayList: [] }) };
      if (url.includes('/queryTjlbInfo/')) return { body: JSON.stringify({ result: 0, signFullStatus: 0 }) };
      if (url.includes('/ContinuousSignIn/getActivityMain/')) return { body: JSON.stringify({ result: 0, list: [] }) };
      if (url.includes('/ActSignintoflip/queryStatus/')) return { body: JSON.stringify({ result: 0, count: 0 }) };
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await bj.cronMain();
  assert.strictEqual(notifications.length, 1);
  assert.ok(notifications[0].title.includes('(2账号)'), 'Notification title should show 2 accounts');
  assert.ok(notifications[0].body.includes('[1/2] 📱 138****0001'), 'Missing account 1 header');
  assert.ok(notifications[0].body.includes('获得: 50MB'), 'Account 1 should succeed');
  assert.ok(notifications[0].body.includes('[2/2] 📱 139****0002'), 'Missing account 2 header');
  assert.ok(notifications[0].body.includes('Token 已失效 (-99999)'), 'Account 2 error should be isolated and surfaced');
  console.log('[PASS] bj10086 multi-account capture, sequential run, and error isolation work');
}

function testMultiTokenManualSplit() {
  for (const k of Object.keys(store)) delete store[k];
  store.bj10086_token = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa@bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const accts = bj.loadAccounts();
  assert.strictEqual(accts.length, 2, 'Should parse @-separated multi-tokens');
  assert.strictEqual(accts[0].token, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  assert.strictEqual(accts[1].token, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
  console.log('[PASS] bj10086 parses @-separated manual multi-tokens');
}

(async () => {
  testPrefsCompatibility();
  testZsyCryptoCrossVerify();
  testCocEncryptRegression();
  testHookCapture();
  await testCheckinFlowEndToEnd();
  await testCronMainAlwaysRuns();
  await testMultiAccountHookAndCron();
  testMultiTokenManualSplit();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
