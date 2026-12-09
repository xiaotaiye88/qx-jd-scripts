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

const pdd = require('../pdd_manor.js');
pdd.CONF.delayScale = 0;

function testExtractRawDataWithBracesInStrings() {
  const html =
    '<html><body><script>window.rawData = {"globalStore":{"playerInfo":{"user_manor_info":' +
    '{"uid":123456,"tubetoken":"tube_init","water_amount":1500,"desc":"a } b { \\"c\\""}}},' +
    '"extra":true};console.log("ok");</script></body></html>';
  const parsed = pdd.extractRawData(html);
  assert.ok(parsed, 'rawData should parse cleanly');
  const umi = parsed.globalStore.playerInfo.user_manor_info;
  assert.strictEqual(umi.tubetoken, 'tube_init');
  assert.strictEqual(umi.water_amount, 1500);
  assert.strictEqual(umi.desc, 'a } b { "c"');
  console.log('[PASS] extractRawData handles braces/escapes inside strings and trailing JS');
}

function testHookCapture() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  const longAnti = 'A'.repeat(120);
  global.$request = {
    url: 'https://mobile.yangkeduo.com/proxy/api/api/manor/water/cost',
    headers: {
      'User-Agent': 'WeChatMiniApp-UA',
      'anti-token': longAnti,
      Cookie: 'PDDAccessToken=pdd_tok_abc; pdd_user_id=998877; api_uid=api123',
    },
  };
  pdd.hookMain();
  assert.strictEqual(pdd.extractCookieVal(store.pdd_manor_cookie, 'PDDAccessToken'), 'pdd_tok_abc');
  assert.strictEqual(store.pdd_manor_anti_token, longAnti);
  assert.strictEqual(store.pdd_manor_ua, 'WeChatMiniApp-UA');
  assert.strictEqual(store.ddgyck, 'pdd_tok_abc');
  assert.strictEqual(notifications.length, 1);

  delete global.$request;
  console.log('[PASS] hookMain captures Cookie, anti-token, UA, and syncs ddgyck');
}

async function testCronMainFullFlow() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.pdd_manor_cookie = 'PDDAccessToken=pdd_tok_abc; pdd_user_id=998877';
  store.pdd_manor_anti_token = 'A'.repeat(120);
  store.pdd_manor_water_times = '3';
  store.pdd_manor_water_amount = '100';
  store.pdd_manor_min_water = '200';
  store.pdd_manor_steal_water = 'true';
  store.pdd_manor_claim_missions = 'true';
  store.pdd_manor_do_browse = 'true';

  const nowSec = (() => {
    const d = new Date();
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  })();

  let waterCount = 0;
  let browseDone = false;
  let doneCalled = false;
  global.$done = () => { doneCalled = true; };

  global.$task = {
    fetch: async ({ url, headers, body }) => {
      if (url.includes('/garden_index_lz_0.html')) {
        const raw = {
          globalStore: {
            playerInfo: {
              user_manor_info: {
                uid: 998877,
                tubetoken: 'tube_ssr_1',
                water_amount: 1000,
                product: { level: 5, level_own_amount: 1600, level_amount: 2000 },
                activity_vo_map: {
                  200263: { activity_id: 200263, status: 1 },
                  201802: {
                    activity_id: 201802,
                    sub_task_list: [
                      { task_id: 1, gain_type: 1, status: 2 },
                      { task_id: 2, gain_type: 1, status: 1 },
                      { task_id: 3, gain_type: 3, status: 9, target_scan_second: 30 },
                    ],
                  },
                },
                mission_list: {
                  37265: {
                    finished_count: 0,
                    max_count: 3,
                    periodList: [{ start: Math.max(0, nowSec - 60), end: nowSec + 60 }],
                  },
                  36069: { finished_count: 0, max_count: 1, unified_status: 200 },
                  37210: { finished_count: 0, max_count: 3, unified_status: 200, next_available_time: 0 },
                  36155: { finished_count: 0, max_count: 3, unified_status: 200, next_available_time: 0 },
                },
              },
            },
          },
        };
        return {
          headers: { 'Set-Cookie': 'api_uid=new_uid; Path=/' },
          body: `<script>window.rawData = ${JSON.stringify(raw)};</script>`,
        };
      }

      const parsedBody = JSON.parse(body || '{}');
      assert.strictEqual(headers['anti-token'], 'A'.repeat(120), 'anti-token missing');
      assert.ok(url.includes('pdduid=998877'), 'Missing pdduid query param on: ' + url);

      if (url.includes('/manor/mission/complete/gain')) {
        assert.ok(/[?&]ts=\d+/.test(url), 'Missing ts query param on complete/gain: ' + url);
        if (parsedBody.mission_type === 37210) {
          return {
            headers: {},
            body: JSON.stringify({ result: null, water_amount: 1045, reward_list: [{ reward_type: 3, reward_amount: 1 }] }),
          };
        }
        if (parsedBody.mission_type === 36155) {
          return {
            headers: {},
            body: JSON.stringify({ result: null, water_amount: 1055, reward_list: [{ reward_type: 1, reward_amount: 10 }] }),
          };
        }
        throw new Error('Unexpected complete/gain mission_type: ' + parsedBody.mission_type);
      }
      if (url.includes('/manor/mission/complete')) {
        assert.ok(/[?&]ts=\d+/.test(url), 'Missing ts query param on mission/complete: ' + url);
        if (parsedBody.mission_type === 37265) {
          assert.strictEqual(parsedBody.tubetoken, 'tube_ssr_1');
          return {
            headers: {},
            body: JSON.stringify({ result: true, reward_amount: 25, water_amount: 1025, tubetoken: 'tube_meal_2' }),
          };
        }
        if (parsedBody.mission_type === 36069) {
          return { headers: {}, body: JSON.stringify({ result: true, water_amount: 1045 }) };
        }
        assert.strictEqual(parsedBody.mission_type, 39001);
        return {
          headers: {},
          body: JSON.stringify({ result: true, reward_amount: 30, water_amount: 1185, tubetoken: 'tube_mission_4' }),
        };
      }
      if (url.includes('/manor/common/water/gain')) {
        if (parsedBody.type === 200263) {
          assert.strictEqual(parsedBody.tubetoken, 'tube_meal_2');
          return {
            headers: {},
            body: JSON.stringify({
              success: true,
              reward_list: [{ reward_amount: 20 }],
              water_amount: 1045,
              tubetoken: 'tube_gain_3',
            }),
          };
        }
        if (parsedBody.type === 201802) {
          const tid = parsedBody.params && parsedBody.params.taskId;
          if (tid === 1) {
            return {
              headers: {},
              body: JSON.stringify({
                success: true,
                reward_list: [{ reward_type: 1, reward_amount: 60 }],
                water_amount: 1245,
                activity_vo_map: {
                  201802: {
                    sub_task_list: [
                      { task_id: 1, gain_type: 1, status: 3 },
                      { task_id: 2, gain_type: 1, status: 1 },
                      { task_id: 3, gain_type: 3, status: 9, target_scan_second: 30 },
                    ],
                  },
                },
              }),
            };
          }
          if (tid === 2) {
            return {
              headers: {},
              body: JSON.stringify({
                success: true,
                reward_list: [{ reward_type: 1, reward_amount: 70 }],
                water_amount: 1015,
                activity_vo_map: {
                  201802: {
                    sub_task_list: [
                      { task_id: 1, gain_type: 1, status: 3 },
                      { task_id: 2, gain_type: 1, status: 3 },
                      { task_id: 3, gain_type: 3, status: 1, target_scan_second: 30 },
                    ],
                  },
                },
              }),
            };
          }
          if (tid === 3) {
            browseDone = true;
            return {
              headers: {},
              body: JSON.stringify({
                success: true,
                reward_list: [{ reward_type: 1, reward_amount: 60 }],
                water_amount: 1075,
                activity_vo_map: {
                  201802: {
                    sub_task_list: [
                      { task_id: 1, gain_type: 1, status: 3 },
                      { task_id: 2, gain_type: 1, status: 3 },
                      { task_id: 3, gain_type: 3, status: 3 },
                    ],
                  },
                },
              }),
            };
          }
        }
        throw new Error('Unexpected common/water/gain: ' + body);
      }
      if (url.includes('/manor/water/gain')) {
        assert.strictEqual(parsedBody.activity_id, 201763);
        assert.strictEqual(parsedBody.mission_type, 38185);
        return {
          headers: {},
          body: JSON.stringify({
            water_amount: 1155,
            reward_list: [{ reward_type: 4132, reward_amount: 100 }],
            tubetoken: 'tube_tank_1',
          }),
        };
      }
      if (url.includes('/manor/mission/list')) {
        return {
          headers: {},
          body: JSON.stringify({
            water_amount: 1055,
            mission_list: {
              39001: { finished_count: 1, drawed_count: 0 },
            },
            activity_vo_map: {
              201763: {
                mission_list: {
                  38185: { finished_count: 1, drawed_count: 0, unified_status: 300 },
                  38187: { finished_count: 0, drawed_count: 0, unified_status: 200 },
                },
              },
            },
          }),
        };
      }
      if (url.includes('/manor-query/friend/list/page')) {
        return {
          headers: {},
          body: JSON.stringify({
            friend_list: [
              { uid: 111111, steal_water_status: { status: 2 } },
              { uid: 222222, steal_water_status: { status: 1 } },
            ],
          }),
        };
      }
      if (url.includes('/manor/steal/water')) {
        assert.strictEqual(parsedBody.friend_uid, 111111);
        return {
          headers: {},
          body: JSON.stringify({
            steal_amount: 15,
            water_amount: 1090,
            left_can_steal_count: 0,
            tubetoken: 'tube_steal_5',
          }),
        };
      }
      if (url.includes('/manor/water/cost')) {
        assert.ok(parsedBody.last_stay_time >= 5, 'last_stay_time must be >= 5');
        waterCount++;
        const nextWater = 1245 - waterCount * 100;
        const respObj = {
          now_water_amount: nextWater,
          tubetoken: `tube_water_${waterCount}`,
          product: { level: 5, level_own_amount: 1600 + waterCount * 100, level_amount: 2000 },
        };
        if (waterCount === 3) {
          respObj.activity_vo_map = {
            201802: {
              sub_task_list: [
                { task_id: 1, gain_type: 1, status: 3 },
                { task_id: 2, gain_type: 1, status: 2 },
                { task_id: 3, gain_type: 3, status: 9, target_scan_second: 30 },
              ],
            },
          };
        }
        return { headers: {}, body: JSON.stringify(respObj) };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await pdd.cronMain();
  assert.ok(doneCalled, '$done() not called');
  assert.strictEqual(waterCount, 3, 'Should water 3 times');
  assert.ok(browseDone, 'Should claim 201802 browse task');
  assert.strictEqual(store.pdd_manor_tubetoken, 'tube_steal_5', 'tubetoken should rotate through steal');
  assert.strictEqual(notifications.length, 1);
  const msg = notifications[0].body;
  assert.ok(msg.includes('三餐领水: +25g'), 'Missing meal water');
  assert.ok(msg.includes('气泡领水: +20g'), 'Missing bubble water gain');
  assert.ok(msg.includes('打卡成功'), 'Missing 36069 checkin');
  assert.ok(msg.includes('免费化肥 +1'), 'Missing 37210 fertilizer');
  assert.ok(msg.includes('免费水滴 +10g'), 'Missing 36155 free water');
  assert.ok(msg.includes('储水罐 1 项(+100)'), 'Missing 201763 tank gain');
  assert.ok(msg.includes('达标任务 1 项(+30g)'), 'Missing mission reward');
  assert.ok(msg.includes('浇水: 3 次 (共 300g)'), 'Missing watering');
  assert.ok(msg.includes('闯关领水: 达标领奖 2 项 (+130g) / 浏览任务 (+60g)'), 'Missing 201802 summary');
  assert.ok(msg.includes('好友偷水: 1 位 (+15g)'), 'Missing steal water');
  assert.ok(msg.includes('结余水滴: 1090g'), 'Missing final water balance');
  console.log('[PASS] cronMain executes full human-paced tasks (37265/200263/36069/37210/36155/201763/201802/water/steal)');
}

async function testRiskControlTransparency() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.pdd_manor_cookie = 'PDDAccessToken=pdd_tok_abc';
  store.pdd_manor_water_times = '1';
  store.pdd_manor_steal_water = 'false';
  store.pdd_manor_claim_missions = 'false';

  global.$task = {
    fetch: async ({ url }) => {
      if (url.includes('/garden_index_lz_0.html')) {
        const raw = {
          globalStore: {
            playerInfo: {
              user_manor_info: {
                uid: 998877,
                tubetoken: 'tube_1',
                water_amount: 500,
                product: { level: 5, level_own_amount: 100, level_amount: 2000 },
              },
            },
          },
        };
        return { headers: {}, body: `<script>window.rawData = ${JSON.stringify(raw)};</script>` };
      }
      if (url.includes('/manor/water/cost')) {
        return { headers: {}, body: JSON.stringify({ error_code: 54001, error_msg: '操作频繁，请稍后再试' }) };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await pdd.cronMain();
  assert.strictEqual(notifications.length, 1);
  assert.ok(notifications[0].body.includes('浇水受阻: 操作频繁，请稍后再试'));
  console.log('[PASS] Risk-control errors are surfaced transparently');
}

async function testHeaderOnlyCaptureAndFallback() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  // 1) AccessToken header without Cookie should populate pdd_manor_cookie
  global.$request = {
    url: 'https://api.pinduoduo.com/api/galilei/refresh/token?pdduid=123',
    headers: { AccessToken: 'hdr_tok_only' },
  };
  pdd.hookMain();
  assert.strictEqual(pdd.extractCookieVal(store.pdd_manor_cookie, 'PDDAccessToken'), 'hdr_tok_only');
  assert.strictEqual(store.ddgyck, 'hdr_tok_only');
  assert.strictEqual(notifications.length, 1);
  delete global.$request;

  // 2) Fallback from pdd_access_token when pdd_manor_cookie is empty
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;
  store.pdd_access_token = 'tok_from_pdd_capture';
  store.pdd_manor_water_times = '0';
  store.pdd_manor_steal_water = 'false';
  store.pdd_manor_claim_missions = 'false';

  let seenCookie = '';
  global.$task = {
    fetch: async ({ url, headers }) => {
      if (url.includes('/garden_index_lz_0.html')) {
        seenCookie = headers.Cookie;
        const raw = {
          globalStore: {
            playerInfo: {
              user_manor_info: { uid: 998877, tubetoken: 'tube_fb', water_amount: 300, product: { level: 5 } },
            },
          },
        };
        return { headers: {}, body: `<script>window.rawData = ${JSON.stringify(raw)};</script>` };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await pdd.cronMain();
  assert.ok(seenCookie.includes('PDDAccessToken=tok_from_pdd_capture'));
  assert.ok(store.pdd_manor_cookie.includes('PDDAccessToken=tok_from_pdd_capture'));
  console.log('[PASS] AccessToken header capture and pdd_access_token fallback work');
}

async function testNullWaterAmountDoesNotZeroBalance() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.pdd_manor_cookie = 'PDDAccessToken=only_one_key';
  store.pdd_manor_water_times = '1';
  store.pdd_manor_water_amount = '100';
  store.pdd_manor_min_water = '200';
  store.pdd_manor_steal_water = 'false';
  store.pdd_manor_claim_missions = 'true';

  const nowSec = (() => {
    const d = new Date();
    return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
  })();

  let wateredCalls = 0;
  global.$task = {
    fetch: async ({ url }) => {
      if (url.includes('/garden_index_lz_0.html')) {
        const raw = {
          globalStore: {
            playerInfo: {
              user_manor_info: {
                uid: 42730001,
                tubetoken: 'tube_7425',
                water_amount: 7425,
                product: {
                  level: 5,
                  level_own_amount: 1900,
                  level_amount: 2000,
                  limited_time_harvesting_period_vo: { current_weight: 0.67, target_weight: 3.0 },
                },
                activity_vo_map: { 200263: { activity_id: 200263, status: 1 } },
                mission_list: {
                  37265: {
                    finished_count: 0,
                    max_count: 3,
                    periodList: [{ start: Math.max(0, nowSec - 60), end: nowSec + 60 }],
                  },
                },
              },
            },
          },
        };
        return { headers: {}, body: `<script>window.rawData = ${JSON.stringify(raw)};</script>` };
      }
      if (url.includes('/manor/mission/complete')) {
        assert.ok(url.includes('pdduid=42730001'), 'Missing pdduid');
        assert.ok(/[?&]ts=\d+/.test(url), 'Missing ts');
        return {
          headers: {},
          body: JSON.stringify({ result: false, water_amount: null, error_msg: '不在领水时间段' }),
        };
      }
      if (url.includes('/manor/common/water/gain')) {
        return {
          headers: {},
          body: JSON.stringify({ success: false, water_amount: null, error_msg: '暂无可领气泡水' }),
        };
      }
      if (url.includes('/manor/mission/list')) {
        return { headers: {}, body: JSON.stringify({ mission_list: {} }) };
      }
      if (url.includes('/manor/water/cost')) {
        wateredCalls++;
        return {
          headers: {},
          body: JSON.stringify({
            now_water_amount: 7325,
            product: {
              level: 5,
              level_own_amount: 1900,
              level_amount: 2000,
              limited_time_harvesting_period_vo: { current_weight: 0.7, target_weight: 3.0 },
            },
          }),
        };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await pdd.cronMain();
  assert.strictEqual(wateredCalls, 1, 'Watering should NOT be skipped when mealRes.water_amount is null');
  assert.strictEqual(notifications.length, 1);
  const body = notifications[0].body;
  assert.ok(body.includes('⚠️ 三餐领水: 不在领水时间段'), 'Should surface meal error instead of +0g');
  assert.ok(!body.includes('🍚 三餐领水: +0g'), 'Must not falsely claim +0g on failure');
  assert.ok(body.includes('🚿 浇水: 1 次 (共 100g)'), 'Should execute watering using 7425g balance');
  assert.ok(body.includes('结余水滴: 7325g | 进度: Lv.5 (果重 0.70/3斤)'), 'Final balance/harvest weight should match');
  console.log('[PASS] null water_amount does not zero balance and harvest weight formatting works');
}

async function testRiskCircuitBreakerStopsSubsequentRequests() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.pdd_manor_cookie = 'PDDAccessToken=only_one_key';
  store.pdd_manor_water_times = '2';
  store.pdd_manor_steal_water = 'true';
  store.pdd_manor_claim_missions = 'true';
  store.pdd_manor_do_browse = 'true';

  global.$task = {
    fetch: async ({ url, body }) => {
      if (url.includes('/garden_index_lz_0.html')) {
        const raw = {
          globalStore: {
            playerInfo: {
              user_manor_info: {
                uid: 42730001,
                tubetoken: 'tube_rc',
                water_amount: 5000,
                product: { level: 5, level_own_amount: 1900, level_amount: 2000 },
                activity_vo_map: {
                  201802: {
                    sub_task_list: [{ task_id: 3, gain_type: 3, status: 1, target_scan_second: 30 }],
                  },
                },
                mission_list: {
                  36155: { finished_count: 0, max_count: 3, unified_status: 200, next_available_time: 0 },
                },
              },
            },
          },
        };
        return { headers: {}, body: `<script>window.rawData = ${JSON.stringify(raw)};</script>` };
      }
      if (url.includes('/manor/mission/complete/gain')) {
        const parsed = JSON.parse(body || '{}');
        assert.strictEqual(parsed.mission_type, 36155);
        return {
          headers: {},
          body: JSON.stringify({ error_code: 10018, error_msg: '当前用户状态异常，请稍后重试' }),
        };
      }
      throw new Error('Circuit breaker failed — subsequent URL called after 10018: ' + url);
    },
  };

  await pdd.cronMain();
  assert.strictEqual(notifications.length, 1);
  const body = notifications[0].body;
  assert.ok(body.includes('🛡️ 风控保护: 触发临时风控(10018)'), 'Should surface 10018 circuit breaker');
  assert.ok(body.includes('💡 提示: 当前仅保存了部分凭证'), 'Should emit partial credential diagnostic hint');
  assert.ok(body.includes('结余水滴: 5000g'), 'Balance should remain intact');
  console.log('[PASS] 10018 risk circuit breaker immediately halts subsequent water/browse/steal requests');
}

async function testSkip200263WhenInactive() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.pdd_manor_cookie = 'PDDAccessToken=tok; pdd_user_id=998877; api_uid=1; _nano_fp=2; pdd_vds=3';
  store.pdd_manor_anti_token = 'C'.repeat(120);
  store.pdd_manor_water_times = '0';
  store.pdd_manor_steal_water = 'false';
  store.pdd_manor_claim_missions = 'true';

  global.$task = {
    fetch: async ({ url }) => {
      if (url.includes('/garden_index_lz_0.html')) {
        const raw = {
          globalStore: {
            playerInfo: {
              user_manor_info: {
                uid: 998877,
                tubetoken: 'tube_1',
                water_amount: 500,
                water_bucket_vo: { bucket_water_amount: 50000 },
                activity_vo_map: { 200263: { activity_id: 200263, status: 2 } },
                product: { level: 5, level_own_amount: 100, level_amount: 2000 },
              },
            },
          },
        };
        return { headers: {}, body: `<script>window.rawData = ${JSON.stringify(raw)};</script>` };
      }
      if (url.includes('/manor/common/water/gain')) {
        throw new Error('Should NOT call /manor/common/water/gain when 200263 status != 1');
      }
      if (url.includes('/manor/mission/list')) {
        return { headers: {}, body: JSON.stringify({ mission_list: {} }) };
      }
      throw new Error('Unexpected URL: ' + url);
    },
  };

  await pdd.cronMain();
  assert.strictEqual(notifications.length, 1);
  assert.ok(!notifications[0].body.includes('气泡领水'), 'Should not invoke or log 200263 when status != 1');
  console.log('[PASS] Skips /manor/common/water/gain when activity 200263 status != 1');
}

function testHookUpgradesHydratedCookie() {
  for (const k of Object.keys(store)) delete store[k];
  notifications.length = 0;

  store.pdd_manor_cookie = 'PDDAccessToken=same_tok';
  const longAnti = 'B'.repeat(120);

  global.$request = {
    url: 'https://mobile.yangkeduo.com/proxy/api/api/manor/water/cost?pdduid=42730001',
    headers: {
      'User-Agent': 'WeChatMiniApp-UA',
      'anti-token': longAnti,
      Cookie: 'PDDAccessToken=same_tok; pdd_user_id=42730001; api_uid=abc; _nano_fp=xyz; pdd_vds=vds1',
    },
  };
  pdd.hookMain();
  delete global.$request;

  assert.strictEqual(pdd.extractCookieVal(store.pdd_manor_cookie, 'pdd_user_id'), '42730001');
  assert.strictEqual(pdd.extractCookieVal(store.pdd_manor_cookie, '_nano_fp'), 'xyz');
  assert.strictEqual(store.pdd_manor_anti_token, longAnti);
  assert.strictEqual(notifications.length, 1, 'Should notify user when bare token upgrades to full cookie + anti-token');
  console.log('[PASS] hookMain upgrades 1-key hydrated cookie to full multi-key cookie with notification');
}

(async () => {
  testExtractRawDataWithBracesInStrings();
  testHookCapture();
  await testCronMainFullFlow();
  await testRiskControlTransparency();
  await testHeaderOnlyCaptureAndFallback();
  await testNullWaterAmountDoesNotZeroBalance();
  await testRiskCircuitBreakerStopsSubsequentRequests();
  await testSkip200263WhenInactive();
  testHookUpgradesHydratedCookie();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
