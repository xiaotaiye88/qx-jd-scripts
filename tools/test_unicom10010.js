'use strict';

const assert = require('assert');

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

const unicom = require('../unicom10010.js');
unicom.CONF.delayScale = 0;

function testCookieMergeWithExpiresComma() {
  const base = 'ecs_token=old_tok; c_mobile=18600000000; other=1';
  const setCookie =
    'ecs_token=new_tok; Expires=Wed, 09 Dec 2026 03:00:00 GMT; Path=/, ' +
    't3_token=t3_val; Expires=Thu, 10 Dec 2026 03:00:00 GMT; Path=/';
  const merged = unicom.mergeCookies(base, setCookie);
  assert.strictEqual(unicom.extractCookieVal(merged, 'ecs_token'), 'new_tok');
  assert.strictEqual(unicom.extractCookieVal(merged, 't3_token'), 't3_val');
  assert.strictEqual(unicom.extractCookieVal(merged, 'c_mobile'), '18600000000');
  assert.strictEqual(unicom.extractCookieVal(merged, 'other'), '1');
  console.log('[PASS] mergeCookies handles Set-Cookie Expires commas cleanly');
}

function testHookCapture() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  // 1) onLine.htm body capture
  global.$request = {
    url: 'https://loginxx.10010.com/mobileService/onLine.htm',
    headers: {
      'User-Agent': 'ChinaUnicom4.x/13.2',
      Cookie: 'ecs_token=tok_from_online; c_mobile=18600000000',
    },
    body: 'reqtime=1000&version=iphone_c@13.0200&token_online=online_tok_1&appId=dummy_appid',
  };
  unicom.hookMain();
  assert.ok(store.unicom10010_online_body.includes('token_online=online_tok_1'));
  assert.strictEqual(unicom.extractCookieVal(store.unicom10010_cookie, 'ecs_token'), 'tok_from_online');
  assert.strictEqual(notifications.length, 1);

  // 2) activity.10010.com header + imei capture
  global.$request = {
    url: 'https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getContinuous?taskId=&channel=shouye&imei=TEST-IMEI-001',
    headers: {
      Cookie: 'ecs_token=tok_updated; t3_token=t3_abc; c_mobile=18600000000',
    },
  };
  unicom.hookMain();
  assert.strictEqual(unicom.extractCookieVal(store.unicom10010_cookie, 'ecs_token'), 'tok_updated');
  assert.strictEqual(store.unicom10010_imei, 'TEST-IMEI-001');
  assert.strictEqual(notifications.length, 2);

  delete global.$request;
  console.log('[PASS] hookMain captures onLine token_online, ecs_token, and imei');
}

async function testFullCronFlow() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.unicom10010_cookie = 'ecs_token=tok_1; c_mobile=18600000000';
  store.unicom10010_online_url = 'https://loginxx.10010.com/mobileService/onLine.htm';
  store.unicom10010_online_body = 'reqtime=1000&token_online=online_tok_1&appId=dummy';
  store.unicom10010_imei = 'TEST-IMEI-001';
  store.unicom10010_do_tasks = 'true';
  store.unicom10010_do_ttvillage = 'true';
  store.unicom10010_tt_charge = 'true';

  let ttGameCalls = 0;
  let chargeCalls = 0;
  let doneCalled = false;
  global.$done = () => { doneCalled = true; };

  global.$task = {
    fetch: async ({ url, headers, body }) => {
      if (url.includes('/mobileService/onLine.htm')) {
        assert.ok(!body.includes('reqtime=1000'), 'reqtime should be updated');
        return {
          headers: { 'Set-Cookie': 'ecs_token=tok_refreshed; Path=/' },
          body: JSON.stringify({ code: '0', token_online: 'online_tok_2' }),
        };
      }
      if (url.includes('/signin/getContinuous')) {
        assert.ok(headers.Cookie.includes('ecs_token=tok_refreshed'), 'should use refreshed cookie');
        return {
          headers: {},
          body: JSON.stringify({ code: '0000', data: { todayIsSignIn: 'n', continueCountCur: '2' } }),
        };
      }
      if (url.includes('/signin/daySign')) {
        return {
          headers: {},
          body: JSON.stringify({ code: '0000', data: { prizeName: '0.01元话费红包' } }),
        };
      }
      if (url.includes('/signin/getIntegral')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { integralTotal: '5688' } }) };
      }
      if (url.includes('/floor/getMonthSign')) {
        return {
          headers: {},
          body: JSON.stringify({
            code: '0000',
            data: {
              taskList: [
                { id: 'mid1', taskId: 'mtask1', taskName: '第一个月', taskStatus: '1' },
                { id: 'mid2', taskId: 'mtask2', taskName: '第二个月', taskStatus: '0' },
              ],
            },
          }),
        };
      }
      if (url.includes('/task/taskList?type=0')) {
        return {
          headers: {},
          body: JSON.stringify({
            code: '0000',
            data: {
              taskList: [
                { id: 't_todo', taskName: '逛逛任务', taskState: '1' },
                { id: 't_wait', taskName: '待领任务', taskState: '0' },
                { id: 't_done', taskName: '已领任务', taskState: '3' },
              ],
            },
          }),
        };
      }
      if (url.includes('/task/taskList?type=1')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { taskList: [] } }) };
      }
      if (url.includes('/task/completeTask')) {
        assert.ok(url.includes('taskId=t_todo'));
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { taskId: 't_todo' } }) };
      }
      if (url.includes('/task/getTaskReward')) {
        if (url.includes('taskType=30')) {
          return { headers: {}, body: JSON.stringify({ code: '0000', data: { prizeName: '话费红包', prizeNameRed: '+0.05元' } }) };
        }
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { prizeName: '话费红包', prizeNameRed: '+0.03元' } }) };
      }
      if (url.includes('/cu-ca-app-front/v1/login/ttGame')) {
        ttGameCalls++;
        if (ttGameCalls === 1) {
          return {
            headers: { 'Set-Cookie': 'CucaSession=sess1; Path=/' },
            body: JSON.stringify({ code: '4003', data: 'https://epay.10010.com/woauth2/login?mock=1' }),
          };
        }
        return { headers: {}, body: JSON.stringify({ code: '0000' }) };
      }
      if (url.includes('/woauth2/login')) {
        return { headers: {}, body: '<script>var token = "wo_tok_123";</script>' };
      }
      if (url.includes('/woauth2/after-collected-device-digest')) {
        assert.ok(url.includes('wo_tok_123'));
        return {
          headers: { Location: 'https://m.client.10010.com/mobileService/openPlatform/openPlatLineNew.htm?to_url=mock' },
          body: '',
        };
      }
      if (url.includes('openPlatLineNew.htm')) {
        assert.ok(headers.Cookie.includes('ecs_token=tok_refreshed'));
        return {
          headers: { Location: 'https://epay.10010.com/woauth2/sjyyt-new/callback-for-ticket?ticket=tk1' },
          body: '',
        };
      }
      if (url.includes('/callback-for-ticket')) {
        return { headers: { Location: 'https://epay.10010.com/cu-ca-app-front/v1/login/callback?rptid=r1' }, body: '' };
      }
      if (url.includes('/v1/login/callback')) {
        return { headers: { 'Set-Cookie': 'CucaSession=sess_authed; Path=/' }, body: '' };
      }
      if (url.includes('/cu-ca-game-front/user/v1/login')) {
        assert.ok(headers.Cookie.includes('CucaSession=sess_authed'));
        return {
          headers: {},
          body: JSON.stringify({
            code: 0,
            token: 'tt_uuid_token',
            data: { userId: 'u1001', chargeLevel: { carbonNum: 120, land: 4 } },
          }),
        };
      }
      if (url.includes('/client/v1/sign/info')) {
        assert.strictEqual(headers.Authorization, 'tt_uuid_token');
        return { headers: {}, body: JSON.stringify({ code: 0, data: { signinCode: 'sc1' } }) };
      }
      if (url.includes('/client/v1/sign/user')) {
        return { headers: {}, body: JSON.stringify({ code: 0, serverTime: Date.now(), data: { lastSigninTime: null } }) };
      }
      if (url.includes('/client/v1/sign/signIn')) {
        return { headers: {}, body: JSON.stringify({ code: 0 }) };
      }
      if (url.includes('/user/v1/start')) {
        return { headers: {}, body: JSON.stringify({ code: 0, data: { answerNo: 'ans1' } }) };
      }
      if (url.includes('/user/v1/finish')) {
        return { headers: {}, body: JSON.stringify({ code: 0 }) };
      }
      if (url.includes('/client/v1/task/list')) {
        return {
          headers: {},
          body: JSON.stringify({
            code: 0,
            data: [
              {
                taskGroup: 'PALY',
                taskList: [
                  {
                    taskCode: 'GAME1',
                    taskType: 'GAME',
                    taskStatus: chargeCalls === 0 ? 'UNDO' : 'DONE',
                    jumpUrl: 'https://example.com',
                    carbonEnergyAmount: 50,
                  },
                ],
              },
            ],
          }),
        };
      }
      if (url.includes('/client/v1/task/do')) {
        return { headers: {}, body: JSON.stringify({ code: 0 }) };
      }
      if (url.includes('/client/v1/task/finish')) {
        return { headers: {}, body: JSON.stringify({ code: 0 }) };
      }
      if (url.includes('/plant/v1/chargeRecords')) {
        return { headers: {}, body: JSON.stringify({ code: 0, data: [{ status: 2 }] }) };
      }
      if (url.includes('/plant/v1/recordAward')) {
        return { headers: {}, body: JSON.stringify({ code: 0 }) };
      }
      if (url.includes('/plant/v1/user')) {
        return {
          headers: {},
          body: JSON.stringify({
            code: 0,
            data: [
              { landIndex: 1, status: 2, plant: { plantId: 'P_MATURE' } },
              { landIndex: 2, status: 3, plant: { plantId: 'P_GROWING' } },
            ],
          }),
        };
      }
      if (url.includes('/plant/v1/harvest')) {
        return { headers: {}, body: JSON.stringify({ code: 0 }) };
      }
      if (url.includes('/plant/v1/charge')) {
        chargeCalls++;
        return { headers: {}, body: JSON.stringify({ code: 0 }) };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await unicom.cronMain();
  assert.ok(doneCalled, '$done() not called');
  assert.ok(store.unicom10010_online_body.includes('token_online=online_tok_2'), 'token_online should rotate');
  assert.strictEqual(notifications.length, 1);
  const body = notifications[0].body;
  assert.ok(body.includes('186****0000'), 'masked account missing');
  assert.ok(body.includes('签到成功'), 'daily signin missing');
  assert.ok(body.includes('5688'), 'integral missing');
  assert.ok(body.includes('月签有礼'), 'month sign missing');
  assert.ok(body.includes('新领 2 项'), 'daily tasks missing');
  assert.ok(body.includes('通通乡村'), 'ttVillage missing');
  assert.ok(body.includes('分类+50g'), 'trash sorting game missing');
  assert.ok(body.includes('收球✓'), 'hover ball missing');
  assert.ok(body.includes('收获1块'), 'harvest missing');
  assert.ok(body.includes('充能3次'), 'charge count expected 3 (120+50=170 -> 3x50)');
  console.log('[PASS] cronMain end-to-end executes onLine refresh, signin, monthSign, tasks, and full 通通乡村 flow');
}

async function testOnLineBootstrapWhenCookieEmpty() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.unicom10010_online_body = 'reqtime=1000&token_online=online_boot_1&appId=dummy';
  store.unicom10010_do_tasks = 'false';
  store.unicom10010_do_ttvillage = 'false';

  let onlineCalls = 0;
  global.$task = {
    fetch: async ({ url }) => {
      if (url.includes('/mobileService/onLine.htm')) {
        onlineCalls++;
        return {
          headers: { 'Set-Cookie': 'ecs_token=boot_tok; Path=/, c_mobile=18600000000; Path=/' },
          body: JSON.stringify({ code: '0', token_online: 'online_boot_2' }),
        };
      }
      if (url.includes('/signin/getContinuous')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { todayIsSignIn: 'y', continueCountCur: '1' } }) };
      }
      if (url.includes('/signin/getIntegral')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { integralTotal: '100' } }) };
      }
      if (url.includes('/floor/getMonthSign')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { taskList: [] } }) };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await unicom.cronMain();
  assert.strictEqual(onlineCalls, 1, 'should call onLine.htm exactly once to bootstrap');
  assert.strictEqual(unicom.extractCookieVal(store.unicom10010_cookie, 'ecs_token'), 'boot_tok');
  assert.strictEqual(notifications.length, 1);
  assert.ok(notifications[0].body.includes('186****0000'));
  console.log('[PASS] onLine.htm bootstraps Cookie when unicom10010_cookie is initially empty');
}

async function testMultiAccountHookAndCron() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  // Capture account 1 onLine + activity
  global.$request = {
    url: 'https://loginxx.10010.com/mobileService/onLine.htm',
    headers: { Cookie: 'ecs_token=tok_a1; c_mobile=18600000001' },
    body: 'reqtime=1000&token_online=on_a1&appId=app1',
  };
  unicom.hookMain();

  // Switch account and capture account 2
  global.$request = {
    url: 'https://loginxx.10010.com/mobileService/onLine.htm',
    headers: { Cookie: 'ecs_token=tok_a2; c_mobile=18600000002' },
    body: 'reqtime=1000&token_online=on_a2&appId=app2',
  };
  unicom.hookMain();
  delete global.$request;

  const saved = unicom.loadAccounts();
  assert.strictEqual(saved.length, 2, 'Should keep both Unicom accounts');
  assert.strictEqual(saved[0].id, '18600000001');
  assert.strictEqual(saved[1].id, '18600000002');
  assert.ok(notifications[1].sub.includes('共 2 个账号'));

  store.unicom10010_do_tasks = 'false';
  store.unicom10010_do_ttvillage = 'false';
  notifications.length = 0;

  global.$task = {
    fetch: async ({ url, headers, body }) => {
      if (url.includes('/mobileService/onLine.htm')) {
        if (body.includes('on_a1')) {
          return {
            headers: { 'Set-Cookie': 'ecs_token=tok_a1_new; Path=/' },
            body: JSON.stringify({ code: '0', token_online: 'on_a1_rotated' }),
          };
        }
        return {
          headers: {},
          body: JSON.stringify({ code: '1', msg: 'expired' }),
        };
      }
      const isAcc1 = (headers.Cookie || '').includes('tok_a1_new');
      if (url.includes('/signin/getContinuous')) {
        if (isAcc1) {
          return { headers: {}, body: JSON.stringify({ code: '0000', data: { todayIsSignIn: 'n', continueCountCur: '5' } }) };
        }
        return { headers: {}, body: JSON.stringify({ code: '9999', desc: 'Cookie失效' }) };
      }
      if (url.includes('/signin/daySign')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { prizeName: '0.02元红包' } }) };
      }
      if (url.includes('/signin/getIntegral')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { integralTotal: '888' } }) };
      }
      if (url.includes('/floor/getMonthSign')) {
        return { headers: {}, body: JSON.stringify({ code: '0000', data: { taskList: [] } }) };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await unicom.cronMain();
  assert.strictEqual(notifications.length, 1);
  const body = notifications[0].body;
  assert.ok(notifications[0].title.includes('(2账号)'), 'Notification title should show 2 accounts');
  assert.ok(body.includes('[1/2] 📱 186****0001'), 'Missing account 1 header');
  assert.ok(body.includes('签到成功 (0.02元红包)'), 'Account 1 should succeed');
  assert.ok(body.includes('[2/2] 📱 186****0002'), 'Missing account 2 header');
  assert.ok(body.includes('Cookie失效'), 'Account 2 failure should be isolated');

  const after = unicom.loadAccounts();
  assert.ok(after[0].onlineBody.includes('on_a1_rotated'), 'Account 1 token_online should rotate');
  assert.ok(after[1].onlineBody.includes('on_a2'), 'Account 2 onlineBody must stay intact');
  console.log('[PASS] unicom10010 multi-account capture, independent refresh, sequential run, and isolation work');
}

function testMultiCookieManualSplit() {
  for (const k of Object.keys(store)) delete store[k];
  store.unicom10010_cookie = 'ecs_token=t1; c_mobile=18600000011\necs_token=t2; c_mobile=18600000012';
  const accts = unicom.loadAccounts();
  assert.strictEqual(accts.length, 2, 'Should parse newline-separated multi-cookies');
  assert.strictEqual(accts[0].id, '18600000011');
  assert.strictEqual(accts[1].id, '18600000012');
  console.log('[PASS] unicom10010 parses manual multi-cookies');
}

(async () => {
  testCookieMergeWithExpiresComma();
  testHookCapture();
  await testFullCronFlow();
  await testOnLineBootstrapWhenCookieEmpty();
  await testMultiAccountHookAndCron();
  testMultiCookieManualSplit();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
