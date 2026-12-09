/**
 * 拼多多多多果园 (微信小程序版) —— Quantumult X 双模式脚本
 *
 * 用法见同目录 pdd_manor.README.md / pdd_manor.conf
 *
 * 双模式（自动识别，无需手动切换）：
 *   1) rewrite 钩子：打开微信小程序「拼多多 → 多多果园」时自动捕获 Cookie（含 PDDAccessToken）、anti-token、UA
 *   2) cron 定时任务：拉取果园页面 SSR 状态(tubetoken/水滴/作物) -> 三餐领水(37265) -> 滴水壶(200263)
 *                     -> 领取已达标任务 -> 好友偷水 -> 自动浇水
 *
 * 定时执行无静默跳过门禁：每次定时触发或手动运行都会完整执行、打印 [pdd_manor] 日志并发送 $notify 通知。
 */

const CONF = {
  defaultUa:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
    '(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50(0x18003237) NetType/WIFI Language/zh_CN',
  gardenUrl: 'https://mobile.yangkeduo.com/garden_index_lz_0.html',
  origin: 'https://mobile.yangkeduo.com',
  missionActivityIds: [
    201488, 201634, 200370, 200144, 200338, 200217, 200214,
    200250, 200251, 201763, 202003, 201011, 201816, 201089,
  ],
  waterTimes: 3,
  waterAmount: 100,
  minWater: 200,
  stealWater: true,
  claimMissions: true,
  maxStealFriends: 5,
};

const K = {
  cookie: 'pdd_manor_cookie',
  tubetoken: 'pdd_manor_tubetoken',
  antiToken: 'pdd_manor_anti_token',
  ua: 'pdd_manor_ua',
  legacyToken: 'ddgyck',
  waterTimes: 'pdd_manor_water_times',
  waterAmount: 'pdd_manor_water_amount',
  minWater: 'pdd_manor_min_water',
  stealWater: 'pdd_manor_steal_water',
  claimMissions: 'pdd_manor_claim_missions',
};

// ========================= 存储工具 =========================
function pget(key) {
  try {
    if (typeof $prefs.valueForKey === 'function') return $prefs.valueForKey(key);
    if (typeof $prefs.getValueForKey === 'function') return $prefs.getValueForKey(key);
  } catch (e) {}
  return null;
}
function pset(key, val) { try { $prefs.setValueForKey(String(val), key); } catch (e) {} }
function pbool(key, fallback) {
  const v = pget(key);
  if (v === null || v === undefined || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  return s === 'true' || s === '1';
}
function pint(key, fallback) {
  const v = pget(key);
  if (v === null || v === undefined || v === '') return fallback;
  const n = parseInt(String(v).trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
function validWater(val) {
  if (val === null || val === undefined || val === '') return false;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0;
}

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function secondsSinceMidnight() {
  const d = new Date();
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
}

const sleep = ms => new Promise(res => setTimeout(res, ms));

// ========================= Cookie / Header 工具 =========================
function getHeader(headers, name) {
  const target = name.toLowerCase();
  for (const k of Object.keys(headers || {})) {
    if (k.toLowerCase() === target) return headers[k];
  }
  return '';
}

function parseCookieStr(str) {
  const map = {};
  if (!str) return map;
  for (const part of String(str).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) map[name] = val;
  }
  return map;
}

function serializeCookieMap(map) {
  return Object.keys(map).map(k => k + '=' + map[k]).join('; ');
}

function splitSetCookieHeader(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  return String(raw).split(/,\s*(?=[^;\s=]+=[^;]*)/);
}

function mergeCookies(baseStr, setCookieHeaders) {
  const map = parseCookieStr(baseStr);
  const items = splitSetCookieHeader(setCookieHeaders);
  for (const item of items) {
    const first = String(item).split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (!name || val === 'deleted') continue;
    map[name] = val;
  }
  return serializeCookieMap(map);
}

function extractCookieVal(cookieStr, name) {
  return parseCookieStr(cookieStr)[name] || '';
}

// ========================= HTML SSR 解析 =========================
function extractRawData(html) {
  if (!html) return null;
  const marker = /window\.rawData\s*=\s*\{/;
  const m = marker.exec(html);
  if (!m) return null;

  const start = html.indexOf('{', m.index);
  if (start === -1) return null;

  let depth = 0;
  let inStr = false;
  let quote = '';
  let escaped = false;

  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        inStr = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch (e) {
          return null;
        }
      }
    }
  }
  return null;
}

// ========================= HTTP 请求封装 =========================
function httpFetch(opts) {
  return new Promise((resolve, reject) => {
    $task.fetch(opts).then(resolve, reject);
  });
}

async function fetchGardenState(state) {
  const resp = await httpFetch({
    url: CONF.gardenUrl,
    method: 'GET',
    headers: {
      'User-Agent': state.ua,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Referer': CONF.origin + '/',
      'Cookie': state.cookie,
    },
  });
  const sc = getHeader(resp.headers, 'set-cookie');
  if (sc) {
    state.cookie = mergeCookies(state.cookie, sc);
    pset(K.cookie, state.cookie);
  }
  const rawData = extractRawData(resp.body || '');
  const info = rawData && rawData.globalStore && rawData.globalStore.playerInfo && rawData.globalStore.playerInfo.user_manor_info;
  return info || null;
}

async function manorPost(path, payload, state) {
  const bodyObj = Object.assign({ fun_pl: 10 }, payload || {});
  if (state.tubetoken) bodyObj.tubetoken = state.tubetoken;

  const headers = {
    'User-Agent': state.ua,
    'Accept': 'application/json, text/plain, */*',
    'Content-Type': 'application/json;charset=UTF-8',
    'Origin': CONF.origin,
    'Referer': CONF.gardenUrl,
    'Cookie': state.cookie,
  };
  if (state.antiToken) headers['anti-token'] = state.antiToken;

  const qs = [];
  if (path === '/manor/mission/complete') qs.push('ts=' + Date.now());
  if (state.uid) qs.push('pdduid=' + encodeURIComponent(state.uid));
  const reqUrl = CONF.origin + '/proxy/api/api' + path + (qs.length ? '?' + qs.join('&') : '');

  const resp = await httpFetch({
    url: reqUrl,
    method: 'POST',
    headers,
    body: JSON.stringify(bodyObj),
  });

  const sc = getHeader(resp.headers, 'set-cookie');
  if (sc) {
    state.cookie = mergeCookies(state.cookie, sc);
    pset(K.cookie, state.cookie);
  }

  let data = {};
  try {
    data = JSON.parse(resp.body || '{}');
  } catch (e) {
    data = { error_msg: '非 JSON 响应: ' + String(resp.body || '').slice(0, 80) };
  }

  if (data && typeof data.tubetoken === 'string' && data.tubetoken) {
    state.tubetoken = data.tubetoken;
    pset(K.tubetoken, data.tubetoken);
  }
  return data;
}

// ========================= 果园自动化流程 =========================
async function runManorFlows(state, lines) {
  const claimMissions = pbool(K.claimMissions, CONF.claimMissions);
  const stealWater = pbool(K.stealWater, CONF.stealWater);
  const waterTimes = pint(K.waterTimes, CONF.waterTimes);
  const perCost = pint(K.waterAmount, CONF.waterAmount) || 100;
  const minWater = pint(K.minWater, CONF.minWater);

  // 1) 获取 SSR 初始状态
  const info = await fetchGardenState(state);
  if (!info || info.error_code === 40001) {
    const errDesc = info && (info.error_msg || info.error_code) ? ' (' + (info.error_msg || info.error_code) + ')' : '';
    lines.push('⚠️ 登录态已失效' + errDesc + '，请在微信小程序重新打开一次多多果园');
    return;
  }

  if (info.uid) {
    state.uid = String(info.uid);
  }
  if (info.tubetoken) {
    state.tubetoken = info.tubetoken;
    pset(K.tubetoken, info.tubetoken);
  }
  state.waterAmount = validWater(info.water_amount) ? Number(info.water_amount) : 0;
  let product = info.product || {};

  const uidMasked = info.uid ? String(info.uid).slice(0, 4) + '****' : (info.nick_name || '本机');
  lines.push('🌳 账号: ' + uidMasked + ' | 初始水滴: ' + state.waterAmount + 'g');

  // 2) 三餐领水 (37265) + 滴水壶 (200263)
  if (claimMissions) {
    const m37265 = info.mission_list && info.mission_list['37265'];
    if (m37265 && Number(m37265.finished_count || 0) < Number(m37265.max_count || 3)) {
      const nowSec = secondsSinceMidnight();
      const inPeriod = Array.isArray(m37265.periodList) && m37265.periodList.some(
        p => nowSec >= Number(p.start || 0) && nowSec <= Number(p.end || 0)
      );
      if (inPeriod) {
        try {
          const mealRes = await manorPost('/manor/mission/complete', {
            mission_type: 37265,
            fun_id: 'wechat_app_home',
            store_to_water_bag: false,
            biz_ext_map: { bag_type: 1, already_complete_scan: false, is_ui_plus_complete: false },
          }, state);
          if (mealRes.result === true) {
            if (validWater(mealRes.water_amount)) state.waterAmount = Number(mealRes.water_amount);
            lines.push('🍚 三餐领水: +' + (mealRes.reward_amount || 0) + 'g');
          } else if (mealRes.error_msg || mealRes.error_code) {
            lines.push('⚠️ 三餐领水: ' + (mealRes.error_msg || mealRes.error_code));
          }
        } catch (e) {
          lines.push('⚠️ 三餐领水异常: ' + (e && e.message ? e.message : e));
        }
      }
    }

    const act200263 = info.activity_vo_map && info.activity_vo_map['200263'];
    if (act200263 && Number(act200263.status) === 1) {
      try {
        const gainRes = await manorPost('/manor/common/water/gain', {
          fun_id: 'wechat_app_home',
          type: 200263,
          low_end_device: 'false',
          params: { operation_type: 1, operation_channel: 5 },
        }, state);
        if (gainRes.success) {
          if (validWater(gainRes.water_amount)) {
            state.waterAmount = Number(gainRes.water_amount);
          }
          const gained = (gainRes.reward_list || []).reduce((acc, r) => acc + Number(r.reward_amount || 0), 0);
          lines.push('💧 气泡领水: +' + gained + 'g');
        } else if (gainRes.error_msg || gainRes.error_code) {
          lines.push('⚠️ 气泡领水: ' + (gainRes.error_msg || gainRes.error_code));
        }
      } catch (e) {
        lines.push('⚠️ 气泡领水异常: ' + (e && e.message ? e.message : e));
      }
    }

    // 3) 扫描并领取已达标果园任务
    try {
      const mRes = await manorPost('/manor/mission/list', {
        mission_types: [],
        source: 'WATER_LIST_ICON',
        activity_id_list: CONF.missionActivityIds,
        fun_id: 'wechat_app_home',
        lower_end_device: false,
      }, state);
      const candidates = [];
      const collectFrom = map => {
        if (!map || typeof map !== 'object') return;
        for (const mk of Object.keys(map)) {
          const mv = map[mk];
          if (mv && Number(mv.finished_count || 0) > Number(mv.drawed_count || 0)) {
            candidates.push(Number(mk));
          }
        }
      };
      collectFrom(mRes.mission_list);
      if (mRes.activity_vo_map && typeof mRes.activity_vo_map === 'object') {
        for (const ak of Object.keys(mRes.activity_vo_map)) {
          const avo = mRes.activity_vo_map[ak];
          if (avo) collectFrom(avo.mission_list);
        }
      }

      let claimedCnt = 0;
      let claimedWater = 0;
      for (const mType of candidates) {
        if (!Number.isFinite(mType)) continue;
        const cRes = await manorPost('/manor/mission/complete', {
          mission_type: mType,
          fun_id: 'wechat_app_home',
          store_to_water_bag: false,
        }, state);
        if (cRes.result) {
          claimedCnt++;
          claimedWater += Number(cRes.reward_amount || 0);
          if (validWater(cRes.water_amount)) state.waterAmount = Number(cRes.water_amount);
        }
        await sleep(300);
      }
      if (claimedCnt > 0) {
        lines.push('🎁 达标任务: 领取 ' + claimedCnt + ' 项 (+' + claimedWater + 'g)');
      }
    } catch (e) {
      lines.push('⚠️ 任务查询异常: ' + (e && e.message ? e.message : e));
    }
  }

  // 4) 好友偷水
  if (stealWater) {
    try {
      const fRes = await manorPost('/manor-query/friend/list/page', { page_num: 1 }, state);
      const targets = (fRes.friend_list || []).filter(
        f => f && f.uid && f.steal_water_status && Number(f.steal_water_status.status) === 2
      );
      let stolenTotal = 0;
      let stolenCnt = 0;
      for (const friend of targets.slice(0, CONF.maxStealFriends)) {
        const sRes = await manorPost('/manor/steal/water', {
          friend_uid: friend.uid,
          dog_status: 1,
        }, state);
        if (sRes.error_code || sRes.error_msg) break;
        const gain = Number(sRes.steal_amount || sRes.real_steal_friend_water || 0);
        if (gain > 0) {
          stolenTotal += gain;
          stolenCnt++;
        }
        if (sRes.water_amount !== undefined && validWater(sRes.water_amount)) state.waterAmount = Number(sRes.water_amount);
        if (sRes.left_can_steal_count !== undefined && Number(sRes.left_can_steal_count) <= 0) break;
        await sleep(300);
      }
      if (stolenCnt > 0) {
        lines.push('🌊 好友偷水: ' + stolenCnt + ' 位 (+' + stolenTotal + 'g)');
      }
    } catch (e) {
      lines.push('⚠️ 偷水异常: ' + (e && e.message ? e.message : e));
    }
  }

  // 5) 自动浇水
  if (waterTimes > 0) {
    let wateredCnt = 0;
    let waterErr = '';
    for (let i = 0; i < waterTimes; i++) {
      if (state.waterAmount - perCost < minWater) break;
      try {
        const wRes = await manorPost('/manor/water/cost', {
          screen_token: '',
          atw: i > 0,
          location_auth: false,
          last_stay_time: 5,
          can_trigger_random_mission: false,
          product_scene: 0,
          minor: false,
          mission_type: 0,
          cost_water_amount: perCost,
          merge_cost: true,
          fun_id: 'wechat_app_home',
          lower_end_device: false,
          cost_water_competition_in_scene_icon: false,
          is_small_screen: true,
        }, state);
        if (wRes.error_code || wRes.error_msg) {
          waterErr = String(wRes.error_msg || wRes.error_code);
          break;
        }
        wateredCnt++;
        if (validWater(wRes.now_water_amount)) state.waterAmount = Number(wRes.now_water_amount);
        if (wRes.product) product = wRes.product;
        await sleep(500);
      } catch (e) {
        waterErr = e && e.message ? e.message : String(e);
        break;
      }
    }
    if (wateredCnt > 0) {
      lines.push('🚿 浇水: ' + wateredCnt + ' 次 (共 ' + (wateredCnt * perCost) + 'g)');
    } else if (waterErr) {
      lines.push('⚠️ 浇水受阻: ' + waterErr);
    } else {
      lines.push('ℹ️ 浇水: 剩余水滴 ' + state.waterAmount + 'g，保留阈值 ' + minWater + 'g');
    }
  }

  // 6) 当前进度汇总与凭证完整性诊断
  const cookieKeyCount = Object.keys(parseCookieStr(state.cookie)).length;
  if (lines.some(l => l.includes('用户状态异常')) && (cookieKeyCount < 3 || !state.antiToken)) {
    lines.push(
      '💡 提示: 当前仅保存了部分凭证(Cookie ' + cookieKeyCount + ' 项' +
      (state.antiToken ? '' : '，缺 anti-token') +
      ')，请在微信小程序重新打开多多果园并点一次浇水，捕获完整 Cookie 与风控头后重试'
    );
  }
  let lvInfo = '';
  if (product && product.level !== undefined) {
    const harvestVo = product.limited_time_harvesting_period_vo;
    if (harvestVo && Number(harvestVo.target_weight || 0) > 0) {
      lvInfo = 'Lv.' + product.level + ' (果重 ' + Number(harvestVo.current_weight || 0).toFixed(2) + '/' + Number(harvestVo.target_weight) + '斤)';
    } else {
      lvInfo = 'Lv.' + product.level + ' (' + (product.level_own_amount || 0) + '/' + (product.level_amount || 0) + ')';
    }
  }
  lines.push('🌱 结余水滴: ' + state.waterAmount + 'g' + (lvInfo ? ' | 进度: ' + lvInfo : ''));
}

// ========================= 钩子模式 =========================
function hookMain() {
  try {
    const url = ($request && $request.url) || '';
    const headers = ($request && $request.headers) || {};

    const ck = getHeader(headers, 'cookie') || '';
    const hdrToken = getHeader(headers, 'accesstoken') || '';
    const anti = getHeader(headers, 'anti-token') || '';
    const ua = getHeader(headers, 'user-agent') || '';
    const prevAnti = pget(K.antiToken) || '';
    const capturedAnti = Boolean(anti && anti.length > 50);

    if (capturedAnti) {
      pset(K.antiToken, anti);
    }
    if (ua && /mobile\.yangkeduo\.com/.test(url)) {
      pset(K.ua, ua);
    }

    let tokenVal = extractCookieVal(ck, 'PDDAccessToken') || hdrToken;
    const existing = pget(K.cookie) || '';
    const prevToken = extractCookieVal(existing, 'PDDAccessToken');
    const prevKeyCount = Object.keys(parseCookieStr(existing)).length;
    const ckMap = parseCookieStr(ck);
    const ckKeyCount = Object.keys(ckMap).length;
    let merged = existing;
    let updated = false;

    if (ck && (ck.includes('PDDAccessToken=') || (prevToken && ckKeyCount > 1))) {
      merged = mergeCookies(existing, ck.split(';'));
      updated = true;
    } else if (hdrToken) {
      merged = mergeCookies(existing, ['PDDAccessToken=' + hdrToken]);
      updated = true;
    }

    const mergedKeyCount = Object.keys(parseCookieStr(merged)).length;
    if (updated) {
      pset(K.cookie, merged);
      tokenVal = extractCookieVal(merged, 'PDDAccessToken') || tokenVal;
    }

    const upgradedToFullCookie = mergedKeyCount > prevKeyCount && mergedKeyCount >= 3;
    const newlyCapturedAnti = capturedAnti && !prevAnti;
    const newToken = Boolean(tokenVal && tokenVal !== prevToken);

    if (updated || capturedAnti) {
      console.log('[pdd_manor] hook: cookieKeys=' + mergedKeyCount + ', hasAntiToken=' + Boolean(capturedAnti || prevAnti));
    }

    if ((newToken || upgradedToFullCookie || newlyCapturedAnti) && typeof $notify === 'function') {
      if (newToken) console.log('[pdd_manor] hook: captured new PDDAccessToken');
      $notify('拼多多果园凭证', '已更新凭证', 'Cookie (' + mergedKeyCount + ' 项) 与风控参数已保存');
    }

    if (tokenVal) {
      pset(K.legacyToken, tokenVal);
    }
  } catch (e) {
    console.log('[pdd_manor] hook err: ' + (e && e.message ? e.message : e));
  }
  $done({});
}

// ========================= 定时任务模式 =========================
async function cronMain() {
  console.log('[pdd_manor] cron start ' + todayStr());
  let cookie = (pget(K.cookie) || '').trim();
  if (!cookie) {
    const fallback = (pget('pdd_access_token') || pget(K.legacyToken) || '').trim();
    if (fallback) {
      cookie = fallback.includes('=') ? fallback : 'PDDAccessToken=' + fallback;
      pset(K.cookie, cookie);
      console.log('[pdd_manor] hydrated cookie from saved AccessToken');
    }
  }
  if (!cookie) {
    const msg = '未捕获到 Cookie，请开启圈X重写后在微信小程序打开一次拼多多「多多果园」';
    console.log('[pdd_manor] ' + msg);
    if (typeof $notify === 'function') $notify('拼多多多多果园', todayStr(), '❌ ' + msg);
    $done();
    return;
  }

  const state = {
    cookie,
    uid: extractCookieVal(cookie, 'pdd_user_id') || '',
    tubetoken: (pget(K.tubetoken) || '').trim(),
    antiToken: (pget(K.antiToken) || '').trim(),
    ua: (pget(K.ua) || '').trim() || CONF.defaultUa,
    waterAmount: 0,
  };
  const cookieKeyCount = Object.keys(parseCookieStr(cookie)).length;
  console.log('[pdd_manor] init: cookieKeys=' + cookieKeyCount + ', hasAntiToken=' + Boolean(state.antiToken) + ', hasUid=' + Boolean(state.uid));

  const lines = [];
  try {
    await runManorFlows(state, lines);
  } catch (e) {
    lines.push('⚠️ 执行异常: ' + (e && e.message ? e.message : e));
  }

  const summary = lines.join('\n——\n');
  console.log('[pdd_manor] cron done:\n' + summary);
  if (lines.length && typeof $notify === 'function') {
    $notify('拼多多多多果园', todayStr(), summary);
  }
  $done();
}

// ========================= 入口 =========================
if ((typeof $request !== 'undefined' && $request) || (typeof $response !== 'undefined' && $response)) {
  hookMain();
} else if (typeof $prefs !== 'undefined' && typeof $task !== 'undefined') {
  cronMain().catch(e => {
    console.log('[pdd_manor] fatal: ' + (e && e.stack ? e.stack : e));
    if (typeof $notify === 'function') {
      $notify('拼多多多多果园', '执行异常', String(e && e.message ? e.message : e));
    }
    $done();
  });
}

// 供本地 Node 测试使用
if (typeof module !== 'undefined') {
  module.exports = {
    extractRawData,
    mergeCookies,
    extractCookieVal,
    manorPost,
    runManorFlows,
    hookMain,
    cronMain,
    pget,
    pset,
  };
}
