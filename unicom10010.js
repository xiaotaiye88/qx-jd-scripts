/**
 * 中国联通(10010) 每日签到 + 月签礼 + 签到任务 + 通通乡村 —— Quantumult X 双模式脚本
 *
 * 用法见同目录 unicom10010.README.md / unicom10010.conf
 *
 * 双模式（自动识别，无需手动切换）：
 *   1) rewrite 钩子：打开联通 App 首页 / 签到页时自动捕获 Cookie（含 ecs_token）及 onLine.htm 自动续期参数
 *   2) cron 定时任务：自动刷新 Cookie -> 每日签到 -> 月签礼 -> 签到浏览任务 -> 通通乡村（SSO登录/签到/垃圾分类/互动任务/收球/充能收获）
 *
 * 定时执行无静默跳过门禁：每次定时触发或手动运行都会完整执行、打印 [unicom10010] 日志并发送 $notify 通知。
 */

const CONF = {
  h5Ua:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 ' +
    '(KHTML, like Gecko) Mobile/15E148 unicom{version:iphone_c@13.0200}',
  appUa:
    'ChinaUnicom4.x/13.2 (com.chinaunicom.mobilebusiness; build:26; iOS 17.0.0) ' +
    'Alamofire/4.7.3 unicom{version:iphone_c@13.0200}',
  signinReferer: 'https://img.client.10010.com/SigininApp/index.html?cdncachetime=2994640&channel=',
  ttReferer: 'https://epay.10010.com/cu-ca-game-web/index.html',
  defaultOnlineUrl: 'https://loginxx.10010.com/mobileService/onLine.htm',
  doTasks: true,      // 签到页每日浏览/逛逛任务 (BoxJS 键 unicom10010_do_tasks)
  doTtVillage: true,  // 通通乡村活动 (BoxJS 键 unicom10010_do_ttvillage)
  ttCharge: true,     // 通通乡村自动充能/收获 (BoxJS 键 unicom10010_tt_charge)
  ttChannel: '225',
  maxChargePerRun: 12,
  delayScale: 1,      // 账号间停顿缩放系数 (测试时设为 0)
};

const K = {
  accounts: 'unicom10010_accounts',
  cookie: 'unicom10010_cookie',
  onlineUrl: 'unicom10010_online_url',
  onlineBody: 'unicom10010_online_body',
  appUa: 'unicom10010_app_ua',
  imei: 'unicom10010_imei',
  doTasks: 'unicom10010_do_tasks',
  doTtVillage: 'unicom10010_do_ttvillage',
  ttCharge: 'unicom10010_tt_charge',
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

function todayStr() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function sameDayMs(tsA, tsB) {
  const a = new Date(Number(tsA) || 0);
  const b = new Date(Number(tsB) || 0);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

const sleep = ms => new Promise(res => setTimeout(res, ms));

async function humanDelay(minMs, maxMs) {
  const scale = Number(CONF.delayScale);
  if (!Number.isFinite(scale) || scale <= 0) return;
  const ms = Math.round((minMs + Math.random() * Math.max(0, maxMs - minMs)) * scale);
  if (ms > 0) await sleep(ms);
}

function splitMultiCookie(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/[\r\n@]+/)
    .map(s => s.trim())
    .filter(s => s && s.includes('='));
}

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
  // Split combined Set-Cookie header without breaking Expires=Wed, 09 Dec 2026 ...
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
  const map = parseCookieStr(cookieStr);
  return map[name] || '';
}

function maskMobile(val) {
  const s = String(val || '');
  if (/^1\d{10}$/.test(s)) return s.slice(0, 3) + '****' + s.slice(7);
  return s || '未知账号';
}

function extractAccountId(cookieStr) {
  return (
    extractCookieVal(cookieStr, 'c_mobile') ||
    extractCookieVal(cookieStr, 'u_account') ||
    extractCookieVal(cookieStr, 'c_id') ||
    ''
  );
}

function makeAccountDefaults(raw) {
  const a = raw && typeof raw === 'object' ? Object.assign({}, raw) : {};
  a.cookie = String(a.cookie || '').trim();
  const inferredId = extractAccountId(a.cookie);
  a.id = String(a.id || inferredId || 'default').trim();
  a.name = String(a.name || (a.id && a.id !== 'default' ? maskMobile(a.id) : '默认账号')).trim();
  a.onlineUrl = String(a.onlineUrl || '').trim();
  a.onlineBody = String(a.onlineBody || '').trim();
  a.appUa = String(a.appUa || '').trim();
  a.imei = String(a.imei || '').trim();
  a.updatedAt = Number(a.updatedAt || 0) || 0;
  return a;
}

function dedupeAccounts(list) {
  const out = [];
  for (const item of list || []) {
    const a = makeAccountDefaults(item);
    if (!a.cookie && !a.onlineBody) continue;
    const match = out.find(x =>
      (a.id && a.id !== 'default' && x.id === a.id) ||
      (a.id === 'default' && x.id === 'default')
    );
    if (match) {
      if (a.cookie) match.cookie = mergeCookies(match.cookie, a.cookie.split(';'));
      for (const f of ['onlineUrl', 'onlineBody', 'appUa', 'imei']) {
        if (a[f] && (!match[f] || a.updatedAt >= match.updatedAt)) match[f] = a[f];
      }
      if (a.updatedAt > match.updatedAt) match.updatedAt = a.updatedAt;
      const realId = extractAccountId(match.cookie);
      if (realId) {
        match.id = realId;
        match.name = maskMobile(realId);
      }
    } else {
      out.push(a);
    }
  }
  return out;
}

function loadAccounts() {
  let list = [];
  const rawArr = (pget(K.accounts) || '').trim();
  if (rawArr) {
    try {
      const parsed = JSON.parse(rawArr);
      if (Array.isArray(parsed)) list = parsed.map(makeAccountDefaults);
    } catch (e) {}
  }

  const cookies = splitMultiCookie(pget(K.cookie));
  const legacyOnlineUrl = (pget(K.onlineUrl) || '').trim();
  const legacyOnlineBody = (pget(K.onlineBody) || '').trim();
  const legacyAppUa = (pget(K.appUa) || '').trim();
  const legacyImei = (pget(K.imei) || '').trim();

  for (let i = 0; i < cookies.length; i++) {
    const ck = cookies[i];
    const id = extractAccountId(ck) || 'default';
    const existing = list.find(a =>
      (id !== 'default' && a.id === id) ||
      (cookies.length === 1 && a.id === 'default') ||
      (id === 'default' && a.cookie === ck)
    );
    if (existing) {
      existing.cookie = mergeCookies(existing.cookie, ck.split(';'));
      if (id !== 'default') {
        existing.id = id;
        existing.name = maskMobile(id);
      }
      if (cookies.length === 1) {
        if (!existing.onlineUrl && legacyOnlineUrl) existing.onlineUrl = legacyOnlineUrl;
        if (!existing.onlineBody && legacyOnlineBody) existing.onlineBody = legacyOnlineBody;
        if (!existing.appUa && legacyAppUa) existing.appUa = legacyAppUa;
        if (!existing.imei && legacyImei) existing.imei = legacyImei;
      }
    } else {
      list.push(makeAccountDefaults({
        id,
        name: id !== 'default' ? maskMobile(id) : '默认账号',
        cookie: ck,
        onlineUrl: cookies.length === 1 ? legacyOnlineUrl : '',
        onlineBody: cookies.length === 1 ? legacyOnlineBody : '',
        appUa: cookies.length === 1 ? legacyAppUa : '',
        imei: cookies.length === 1 ? legacyImei : '',
      }));
    }
  }

  if (!cookies.length && legacyOnlineBody) {
    const existing = list.find(a => a.onlineBody === legacyOnlineBody || a.id === 'default');
    if (existing) {
      if (!existing.onlineBody) existing.onlineBody = legacyOnlineBody;
      if (!existing.onlineUrl && legacyOnlineUrl) existing.onlineUrl = legacyOnlineUrl;
      if (!existing.appUa && legacyAppUa) existing.appUa = legacyAppUa;
      if (!existing.imei && legacyImei) existing.imei = legacyImei;
    } else {
      list.push(makeAccountDefaults({
        id: 'default',
        name: '待刷新账号',
        cookie: '',
        onlineUrl: legacyOnlineUrl,
        onlineBody: legacyOnlineBody,
        appUa: legacyAppUa,
        imei: legacyImei,
      }));
    }
  }

  return dedupeAccounts(list);
}

function saveAccounts(accounts) {
  const cleaned = dedupeAccounts(accounts);
  pset(K.accounts, JSON.stringify(cleaned));
  if (cleaned.length === 1) {
    const a = cleaned[0];
    if (a.cookie) pset(K.cookie, a.cookie);
    if (a.onlineUrl) pset(K.onlineUrl, a.onlineUrl);
    if (a.onlineBody) pset(K.onlineBody, a.onlineBody);
    if (a.appUa) pset(K.appUa, a.appUa);
    if (a.imei) pset(K.imei, a.imei);
  }
  return cleaned;
}

function upsertAccount(patch) {
  const accounts = loadAccounts();
  const patchId = patch.id || extractAccountId(patch.cookie || '') || '';
  const patchToken = extractCookieVal(patch.cookie || '', 'ecs_token');
  let target = null;

  if (patchId) {
    target = accounts.find(a => a.id === patchId);
  }
  if (!target && patchToken) {
    target = accounts.find(a => extractCookieVal(a.cookie, 'ecs_token') === patchToken);
  }
  if (!target && !patchId) {
    target = accounts.find(a => a.id === 'default') || (accounts.length === 1 ? accounts[0] : null);
  }

  const isNew = !target;
  const prevToken = target ? extractCookieVal(target.cookie, 'ecs_token') : '';
  const prevOnline = target ? target.onlineBody : '';

  if (!target) {
    target = makeAccountDefaults({ id: patchId || 'default' });
    accounts.push(target);
  }

  if (patch.cookie) {
    target.cookie = mergeCookies(target.cookie, patch.cookie.split(';'));
  }
  if (patchId && (target.id === 'default' || target.id === patchId)) {
    target.id = patchId;
    target.name = maskMobile(patchId);
  } else {
    const ckId = extractAccountId(target.cookie);
    if (ckId) {
      target.id = ckId;
      target.name = maskMobile(ckId);
    }
  }
  if (patch.onlineUrl) target.onlineUrl = patch.onlineUrl;
  if (patch.onlineBody) target.onlineBody = patch.onlineBody;
  if (patch.appUa) target.appUa = patch.appUa;
  if (patch.imei) target.imei = patch.imei;
  target.updatedAt = Date.now();

  const saved = saveAccounts(accounts);
  const finalAcct = saved.find(a => a.id === target.id) || target;
  const nextToken = extractCookieVal(finalAcct.cookie, 'ecs_token');
  const nextOnline = finalAcct.onlineBody;

  const tmNew = (nextOnline.match(/(?:^|&)token_online=([^&]+)/) || [])[1] || '';
  const tmOld = (prevOnline.match(/(?:^|&)token_online=([^&]+)/) || [])[1] || '';

  return {
    account: finalAcct,
    isNew,
    tokenChanged: Boolean(nextToken && nextToken !== prevToken),
    onlineChanged: Boolean(tmNew && tmNew !== tmOld),
    total: saved.length,
  };
}

// ========================= HTTP 请求封装 =========================
function httpFetch(opts) {
  return new Promise((resolve, reject) => {
    $task.fetch(opts).then(resolve, reject);
  });
}

async function httpJson(opts) {
  const resp = await httpFetch(opts);
  let data;
  try {
    data = JSON.parse(resp.body);
  } catch (e) {
    data = { __raw: String(resp.body || '').slice(0, 200) };
  }
  return { resp, data };
}

function actHeaders(cookie) {
  return {
    'User-Agent': CONF.h5Ua,
    'Accept': 'application/json, text/plain, */*',
    'Origin': 'https://img.client.10010.com',
    'Referer': CONF.signinReferer,
    'Cookie': cookie,
  };
}

// ========================= Module 0: onLine.htm 自动续期 =========================
async function refreshCookieViaOnLine(arg) {
  const isAcct = arg && typeof arg === 'object';
  const cookie = isAcct ? (arg.cookie || '') : String(arg || '');
  const onlineBody = (isAcct ? arg.onlineBody : pget(K.onlineBody) || '').trim();
  if (!onlineBody) return cookie;

  const onlineUrl = (isAcct ? arg.onlineUrl : pget(K.onlineUrl) || '').trim() || CONF.defaultOnlineUrl;
  const appUa = (isAcct ? arg.appUa : pget(K.appUa) || '').trim() || CONF.appUa;
  const updatedBody = onlineBody.replace(/(^|&)reqtime=\d+/, '$1reqtime=' + Date.now());

  try {
    const { resp, data } = await httpJson({
      url: onlineUrl,
      method: 'POST',
      headers: {
        'User-Agent': appUa,
        'Accept': '*/*',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Cookie': cookie,
      },
      body: updatedBody,
    });
    const sc = getHeader(resp.headers, 'set-cookie');
    let nextCookie = cookie;
    if (sc) {
      nextCookie = mergeCookies(cookie, sc);
      if (isAcct) {
        arg.cookie = nextCookie;
      } else {
        pset(K.cookie, nextCookie);
      }
    }
    if (data && String(data.code) === '0') {
      if (data.token_online) {
        const rotated = updatedBody.replace(/(^|&)token_online=[^&]*/, '$1token_online=' + encodeURIComponent(data.token_online));
        if (isAcct) {
          arg.onlineBody = rotated;
        } else {
          pset(K.onlineBody, rotated);
        }
      }
      if (isAcct) {
        const realId = extractAccountId(nextCookie) || (data.desmobile && /^1\d{10}$/.test(String(data.desmobile)) ? String(data.desmobile) : '');
        if (realId && arg.id === 'default') {
          arg.id = realId;
          arg.name = maskMobile(realId);
        }
      }
      console.log('[unicom10010] onLine refresh ok (ecs_token=' + (extractCookieVal(nextCookie, 'ecs_token') ? 'present' : 'missing') + ')');
    } else {
      console.log('[unicom10010] onLine refresh non-zero: ' + JSON.stringify(data).slice(0, 120));
    }
    return nextCookie;
  } catch (e) {
    console.log('[unicom10010] onLine refresh err: ' + (e && e.message ? e.message : e));
    return cookie;
  }
}

// ========================= Module 1: 每日签到 =========================
async function signinFlow(cookie, lines, acctImei) {
  const imei = (acctImei !== undefined ? String(acctImei || '') : (pget(K.imei) || '')).trim();
  const qUrl =
    'https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getContinuous' +
    '?taskId=&channel=shouye&imei=' + encodeURIComponent(imei);

  const { data: cont } = await httpJson({ url: qUrl, method: 'GET', headers: actHeaders(cookie) });
  if (!cont || cont.code !== '0000') {
    const desc = (cont && (cont.desc || cont.msg || cont.code)) || '响应异常';
    lines.push('⚠️ 每日签到: Cookie 可能已失效 (' + desc + ')，请打开联通 App 刷新');
    return { ok: false };
  }

  const d = cont.data || {};
  let signStatusText = '✅ 今日已签';
  if (d.todayIsSignIn !== 'y') {
    let { data: sr } = await httpJson({
      url: 'https://activity.10010.com/sixPalaceGridTurntableLottery/signin/daySign',
      method: 'POST',
      headers: actHeaders(cookie),
      body: '',
    });
    if (!sr || sr.code !== '0000') {
      const fb = await httpJson({
        url: 'https://act.10010.com/SigninApp/signin/daySign',
        method: 'POST',
        headers: actHeaders(cookie),
        body: '',
      });
      if (fb.data && (fb.data.code === '0000' || fb.data.status === '0000')) {
        sr = fb.data;
      }
    }
    if (sr && (sr.code === '0000' || sr.status === '0000')) {
      const prize = (sr.data && (sr.data.prizeName || sr.data.prizeCount)) || '';
      signStatusText = '🎉 签到成功' + (prize ? ' (' + prize + ')' : '');
    } else {
      const msg = (sr && (sr.desc || sr.msg || sr.code)) || '未知响应';
      signStatusText = '⚠️ 签到失败 (' + msg + ')';
    }
  }

  let integral = '';
  try {
    const { data: ig } = await httpJson({
      url: 'https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getIntegral',
      method: 'GET',
      headers: actHeaders(cookie),
    });
    if (ig && ig.code === '0000' && ig.data && ig.data.integralTotal !== undefined) {
      integral = ig.data.integralTotal;
    }
  } catch (e) {}

  const days = d.continueCountCur || d.continueCount || '';
  lines.push(
    signStatusText +
    (days ? ' | 连签 ' + days + ' 天' : '') +
    (integral !== '' ? ' | 积分 ' + integral : '')
  );
  return { ok: true };
}

// ========================= Module 2: 月签有礼 =========================
async function monthSignFlow(cookie, lines) {
  const { data: res } = await httpJson({
    url: 'https://activity.10010.com/sixPalaceGridTurntableLottery/floor/getMonthSign',
    method: 'GET',
    headers: actHeaders(cookie),
  });
  if (!res || res.code !== '0000') return;
  const list = (res.data && res.data.taskList) || [];
  const claimed = [];
  for (const item of list) {
    if (String(item.taskStatus) === '1' && item.taskId && item.id) {
      const rUrl =
        'https://activity.10010.com/sixPalaceGridTurntableLottery/task/getTaskReward' +
        '?taskId=' + encodeURIComponent(item.taskId) +
        '&taskType=30&id=' + encodeURIComponent(item.id);
      const { data: rw } = await httpJson({ url: rUrl, method: 'GET', headers: actHeaders(cookie) });
      if (rw && rw.code === '0000' && rw.data) {
        const p = (rw.data.prizeName || '') + (rw.data.prizeNameRed || rw.data.prizeCount || '');
        claimed.push((item.taskName || '月签礼') + ': ' + (p || '已领取'));
      }
    }
  }
  if (claimed.length) {
    lines.push('🎁 月签有礼: ' + claimed.join(', '));
  }
}

// ========================= Module 3: 签到页每日任务 =========================
async function dailyTasksFlow(cookie, lines) {
  if (!pbool(K.doTasks, CONF.doTasks)) return;

  const taskMap = {};
  for (const t of ['0', '1']) {
    try {
      const { data } = await httpJson({
        url: 'https://activity.10010.com/sixPalaceGridTurntableLottery/task/taskList?type=' + t,
        method: 'GET',
        headers: actHeaders(cookie),
      });
      if (data && data.code === '0000' && data.data && Array.isArray(data.data.taskList)) {
        for (const item of data.data.taskList) {
          if (item && item.id) taskMap[item.id] = item;
        }
      }
    } catch (e) {}
  }

  const tasks = Object.values(taskMap);
  if (!tasks.length) return;

  const rewards = [];
  let alreadyDone = 0;

  for (const task of tasks) {
    const state = String(task.taskState || '');
    if (state === '3') {
      alreadyDone++;
      continue;
    }
    try {
      let canClaim = state === '0';
      if (state === '1') {
        const compUrl =
          'https://activity.10010.com/sixPalaceGridTurntableLottery/task/completeTask' +
          '?taskId=' + encodeURIComponent(task.id) + '&orderId=&systemCode=QDQD';
        const { data: comp } = await httpJson({ url: compUrl, method: 'GET', headers: actHeaders(cookie) });
        if (comp && comp.code === '0000') {
          canClaim = true;
          await sleep(400);
        }
      }
      if (canClaim) {
        const rwUrl =
          'https://activity.10010.com/sixPalaceGridTurntableLottery/task/getTaskReward' +
          '?taskId=' + encodeURIComponent(task.id);
        const { data: rw } = await httpJson({ url: rwUrl, method: 'GET', headers: actHeaders(cookie) });
        if (rw && rw.code === '0000' && rw.data) {
          const desc = (rw.data.prizeName || '') + (rw.data.prizeNameRed || rw.data.prizeCount || '');
          rewards.push(desc || task.taskName || '已领');
        }
      }
    } catch (e) {
      console.log('[unicom10010] task err (' + task.id + '): ' + (e && e.message ? e.message : e));
    }
  }

  if (rewards.length) {
    lines.push('✅ 每日任务: 新领 ' + rewards.length + ' 项 (' + rewards.slice(0, 5).join(', ') + (rewards.length > 5 ? '…' : '') + ')');
  } else {
    lines.push('✅ 每日任务: 全部已完成 (' + alreadyDone + '/' + tasks.length + ')');
  }
}

// ========================= Module 4: 通通乡村 =========================
async function ttVillageLogin(unicomCookie) {
  let epayCookie = '';
  const epayHeaders = extra => Object.assign({
    'User-Agent': CONF.h5Ua,
    'Accept': 'application/json, text/plain, */*',
    'Origin': 'https://epay.10010.com',
    'Referer': CONF.ttReferer,
    'Cookie': epayCookie,
  }, extra || {});

  // 1) 初始 ttGame 探测登录态
  const step1 = await httpJson({
    url: 'https://epay.10010.com/cu-ca-app-front/v1/login/ttGame?channel=' + CONF.ttChannel + '&rptId=',
    method: 'POST',
    headers: epayHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ unicomTokenId: '' }),
  });
  epayCookie = mergeCookies(epayCookie, getHeader(step1.resp.headers, 'set-cookie'));

  // 2) code === '4003' -> 走 4 跳 woauth2 SSO 重定向链路
  if (step1.data && String(step1.data.code) === '4003' && typeof step1.data.data === 'string') {
    const loginHtmlResp = await httpFetch({
      url: step1.data.data,
      method: 'GET',
      headers: { 'User-Agent': CONF.h5Ua, 'Cookie': epayCookie },
      opts: { redirection: false },
    });
    epayCookie = mergeCookies(epayCookie, getHeader(loginHtmlResp.headers, 'set-cookie'));
    const tm = String(loginHtmlResp.body || '').match(/var\s+token\s*=\s*["']([^"']+)["']/);
    if (!tm) {
      throw new Error('woauth2 页面未找到 token');
    }

    // Hop 1: after-collected-device-digest -> openPlatLineNew
    const hop1 = await httpFetch({
      url:
        'https://epay.10010.com/woauth2/after-collected-device-digest' +
        '?deviceDigestTraceId=&deviceDigestTokenId=&token=' + encodeURIComponent(tm[1]) + '&source=app_sjyyt',
      method: 'GET',
      headers: { 'User-Agent': CONF.h5Ua, 'Cookie': epayCookie },
      opts: { redirection: false },
    });
    epayCookie = mergeCookies(epayCookie, getHeader(hop1.headers, 'set-cookie'));
    const loc1 = getHeader(hop1.headers, 'location');
    if (!loc1) throw new Error('woauth2 hop1 无跳转地址');

    // Hop 2: openPlatLineNew (需要 .10010.com Cookie 换取 ticket)
    const hop2 = await httpFetch({
      url: loc1,
      method: 'GET',
      headers: { 'User-Agent': CONF.h5Ua, 'Cookie': unicomCookie },
      opts: { redirection: false },
    });
    const loc2 = getHeader(hop2.headers, 'location');
    if (!loc2) throw new Error('openPlatLineNew 未返回 ticket 跳转 (Cookie 可能失效)');

    // Hop 3: callback-for-ticket -> login/callback
    const hop3 = await httpFetch({
      url: loc2,
      method: 'GET',
      headers: { 'User-Agent': CONF.h5Ua, 'Cookie': epayCookie },
      opts: { redirection: false },
    });
    epayCookie = mergeCookies(epayCookie, getHeader(hop3.headers, 'set-cookie'));
    const loc3 = getHeader(hop3.headers, 'location');
    if (!loc3) throw new Error('callback-for-ticket 无跳转地址');

    // Hop 4: login/callback -> 绑定 CucaSession
    const hop4 = await httpFetch({
      url: loc3,
      method: 'GET',
      headers: { 'User-Agent': CONF.h5Ua, 'Cookie': epayCookie },
      opts: { redirection: false },
    });
    epayCookie = mergeCookies(epayCookie, getHeader(hop4.headers, 'set-cookie'));

    // 确认 ttGame 登录态
    const step2 = await httpJson({
      url: 'https://epay.10010.com/cu-ca-app-front/v1/login/ttGame?channel=' + CONF.ttChannel + '&rptId=',
      method: 'POST',
      headers: epayHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ unicomTokenId: '' }),
    });
    epayCookie = mergeCookies(epayCookie, getHeader(step2.resp.headers, 'set-cookie'));
  }

  // 3) 获取游戏 userId 与 Bearer/UUID token
  const loginRes = await httpJson({
    url: 'https://epay.10010.com/cu-ca-game-front/user/v1/login',
    method: 'POST',
    headers: epayHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ channel: CONF.ttChannel }),
  });
  epayCookie = mergeCookies(epayCookie, getHeader(loginRes.resp.headers, 'set-cookie'));
  const ld = loginRes.data || {};
  if (ld.code !== 0 || !ld.data || !ld.token) {
    throw new Error('通通乡村登录失败: ' + (ld.msg || ld.code));
  }

  const userId = ld.data.userId;
  const authToken = ld.token;
  const chargeLevel = ld.data.chargeLevel || {};

  async function ttPost(path, payload) {
    const body = Object.assign({ userId, channel: CONF.ttChannel }, payload || {});
    const r = await httpJson({
      url: 'https://epay.10010.com/cu-ca-game-front' + path,
      method: 'POST',
      headers: epayHeaders({
        'Content-Type': 'application/json',
        'Authorization': authToken,
      }),
      body: JSON.stringify(body),
    });
    return r.data || {};
  }

  return {
    userId,
    carbonNum: Number(chargeLevel.carbonNum || 0),
    landCount: Number(chargeLevel.land || 4),
    ttPost,
  };
}

async function ttRunTasks(ttPost) {
  let claimed = 0;
  let energyGain = 0;
  const res = await ttPost('/client/v1/task/list');
  if (res.code !== 0 || !Array.isArray(res.data)) return { claimed, energyGain };

  for (const grp of res.data) {
    for (const t of grp.taskList || []) {
      if (t.taskStatus === 'UNDO' && t.taskType === 'GAME' && t.jumpUrl) {
        await ttPost('/client/v1/task/do', { taskId: t.taskCode });
        const fin = await ttPost('/client/v1/task/finish', { taskId: t.taskCode });
        if (fin.code === 0) {
          claimed++;
          energyGain += Number(t.carbonEnergyAmount || 0);
        }
      } else if (t.taskStatus === 'UNCLA') {
        const fin = await ttPost('/client/v1/task/finish', { taskId: t.taskCode });
        if (fin.code === 0) {
          claimed++;
          energyGain += Number(t.carbonEnergyAmount || 0);
        }
      }
    }
  }
  return { claimed, energyGain };
}

async function ttVillageFlow(cookie, lines) {
  if (!pbool(K.doTtVillage, CONF.doTtVillage)) return;

  let session;
  try {
    session = await ttVillageLogin(cookie);
  } catch (e) {
    lines.push('⚠️ 通通乡村: ' + (e && e.message ? e.message : e));
    return;
  }

  const { ttPost } = session;
  let carbonNum = session.carbonNum;
  const stats = [];

  // 1) 乡村每日签到
  try {
    const si = await ttPost('/client/v1/sign/info');
    const code = si.data && si.data.signinCode;
    if (code) {
      const su = await ttPost('/client/v1/sign/user', { code });
      const signedToday = su.data && su.data.lastSigninTime && sameDayMs(su.serverTime || Date.now(), su.data.lastSigninTime);
      if (signedToday) {
        stats.push('签到✓');
      } else {
        const sr = await ttPost('/client/v1/sign/signIn', { code });
        stats.push(sr.code === 0 ? '签到🎉' : '签到✗');
      }
    }
  } catch (e) {}

  // 2) 垃圾分类小游戏 (+50g 碳能量)
  try {
    const st = await ttPost('/user/v1/start');
    if (st.code === 0 && st.data && st.data.answerNo) {
      const fn = await ttPost('/user/v1/finish', { answerNo: st.data.answerNo });
      if (fn.code === 0) stats.push('分类+50g');
    }
  } catch (e) {}

  // 3) 首次任务扫描
  let totalClaimed = 0;
  try {
    const t1 = await ttRunTasks(ttPost);
    totalClaimed += t1.claimed;
    carbonNum += t1.energyGain;
  } catch (e) {}

  // 4) 收悬浮球能量
  try {
    const balls = await ttPost('/plant/v1/chargeRecords', { land: -1 });
    const harvestable = Array.isArray(balls.data) && balls.data.some(b => Number(b.status) === 2);
    if (harvestable) {
      const ra = await ttPost('/plant/v1/recordAward', { land: -1 });
      if (ra.code === 0) stats.push('收球✓');
    }
  } catch (e) {}

  // 5) 收获成熟作物 & 自动充能
  try {
    const landsRes = await ttPost('/plant/v1/user', { land: session.landCount });
    const lands = Array.isArray(landsRes.data) ? landsRes.data : [];
    let harvested = 0;
    const growLands = [];

    for (const land of lands) {
      if (Number(land.status) === 2 && land.plant && land.plant.plantId) {
        const hv = await ttPost('/plant/v1/harvest', { landIndex: land.landIndex, plantId: land.plant.plantId });
        if (hv.code === 0) harvested++;
      } else if (Number(land.status) === 3 && land.plant && land.plant.plantId) {
        growLands.push(land);
      }
    }
    if (harvested) stats.push('收获' + harvested + '块');

    if (pbool(K.ttCharge, CONF.ttCharge) && growLands.length > 0 && carbonNum >= 50) {
      let charged = 0;
      for (let i = 0; i < CONF.maxChargePerRun && carbonNum >= 50; i++) {
        const target = growLands[i % growLands.length];
        const ch = await ttPost('/plant/v1/charge', {
          landIndex: target.landIndex,
          plantId: target.plant.plantId,
          mock: null,
        });
        if (ch.code !== 0) break;
        charged++;
        carbonNum -= 50;
      }
      if (charged) stats.push('充能' + charged + '次');
    }

    // 充能/收获后再领取达标任务
    const t2 = await ttRunTasks(ttPost);
    totalClaimed += t2.claimed;
    carbonNum += t2.energyGain;
  } catch (e) {}

  if (totalClaimed) stats.push('任务+' + totalClaimed);
  lines.push('🌱 通通乡村: ' + (stats.length ? stats.join(' | ') : '已完成检查') + ' | 碳能量 ' + carbonNum + 'g');
}

// ========================= 钩子模式 =========================
function hookMain() {
  try {
    const url = ($request && $request.url) || '';
    const headers = ($request && $request.headers) || {};

    // Rule A: onLine.htm 自动续期凭证捕获 (token_online + appId + deviceId...)
    if (/\/mobileService\/onLine\.htm/.test(url) && $request && typeof $request.body === 'string' && $request.body.includes('token_online=')) {
      const body = $request.body;
      const ua = getHeader(headers, 'user-agent');
      const reqCk = getHeader(headers, 'cookie');
      const id = extractAccountId(reqCk);

      const res = upsertAccount({
        id,
        cookie: reqCk && reqCk.includes('ecs_token=') ? reqCk : '',
        onlineUrl: url,
        onlineBody: body,
        appUa: ua || '',
      });

      if (res.isNew || res.onlineChanged) {
        console.log('[unicom10010] hook: captured onLine token_online (' + res.account.name + ', total=' + res.total + ')');
        if (typeof $notify === 'function') {
          const sub = '已捕获自动续期凭证' + (res.total > 1 ? ' (共 ' + res.total + ' 个账号)' : '');
          $notify('中国联通凭证', sub, '账号: ' + res.account.name + ' (支持定时刷新 Cookie)');
        }
      }
      $done({});
      return;
    }

    // Rule B: 通用 .10010.com Cookie + imei 捕获
    const reqCookie = getHeader(headers, 'cookie');
    if (reqCookie && reqCookie.includes('ecs_token=')) {
      const imeiMatch = url.match(/[?&]imei=([^&]+)/);
      const imei = imeiMatch && imeiMatch[1] ? decodeURIComponent(imeiMatch[1]) : '';
      const id = extractAccountId(reqCookie);

      const res = upsertAccount({
        id,
        cookie: reqCookie,
        imei,
      });

      if (res.isNew || res.tokenChanged) {
        console.log('[unicom10010] hook: captured new ecs_token (' + res.account.name + ', total=' + res.total + ')');
        if (typeof $notify === 'function') {
          const sub = '已更新 Cookie' + (res.total > 1 ? ' (共 ' + res.total + ' 个账号)' : '');
          $notify('中国联通凭证', sub, '账号: ' + res.account.name);
        }
      }
    }
  } catch (e) {
    console.log('[unicom10010] hook err: ' + (e && e.message ? e.message : e));
  }
  $done({});
}

// ========================= 定时任务模式 =========================
async function cronMain() {
  console.log('[unicom10010] cron start ' + todayStr());
  const accounts = loadAccounts();
  if (accounts.length === 0) {
    const msg = '未捕获到 Cookie，请开启圈X重写后打开一次中国联通 App 首页或签到页';
    console.log('[unicom10010] ' + msg);
    if (typeof $notify === 'function') $notify('中国联通 任务', todayStr(), '❌ ' + msg);
    $done();
    return;
  }

  const blocks = [];
  for (let i = 0; i < accounts.length; i++) {
    if (i > 0) await humanDelay(1500, 2500);
    const acct = accounts[i];
    const acctLines = [];

    if (!acct.cookie && acct.onlineBody) {
      console.log('[unicom10010] cookie empty, bootstrapping via onLine.htm (' + acct.name + ')');
      await refreshCookieViaOnLine(acct);
    } else if (acct.onlineBody) {
      await refreshCookieViaOnLine(acct);
    }

    const displayAcct = maskMobile(extractAccountId(acct.cookie) || (acct.id !== 'default' ? acct.id : ''));
    if (accounts.length > 1) {
      acctLines.push('━━ [' + (i + 1) + '/' + accounts.length + '] 📱 ' + displayAcct + ' ━━');
    } else {
      acctLines.push('📱 账号: ' + displayAcct);
    }

    if (!acct.cookie) {
      acctLines.push('❌ 未获取到有效 Cookie，请打开中国联通 App 刷新');
      blocks.push(acctLines.join('\n——\n'));
      continue;
    }

    let signinOk = true;
    try {
      const sr = await signinFlow(acct.cookie, acctLines, acct.imei);
      signinOk = sr.ok;
    } catch (e) {
      signinOk = false;
      acctLines.push('⚠️ 每日签到异常: ' + (e && e.message ? e.message : e));
    }

    if (signinOk) {
      try { await monthSignFlow(acct.cookie, acctLines); } catch (e) { acctLines.push('⚠️ 月签礼异常: ' + (e && e.message ? e.message : e)); }
      try { await dailyTasksFlow(acct.cookie, acctLines); } catch (e) { acctLines.push('⚠️ 每日任务异常: ' + (e && e.message ? e.message : e)); }
      try { await ttVillageFlow(acct.cookie, acctLines); } catch (e) { acctLines.push('⚠️ 通通乡村异常: ' + (e && e.message ? e.message : e)); }
    }

    blocks.push(acctLines.join('\n——\n'));
  }

  saveAccounts(accounts);

  const summary = blocks.join('\n\n');
  console.log('[unicom10010] cron done:\n' + summary);
  if (typeof $notify === 'function') {
    const title = '中国联通 任务' + (accounts.length > 1 ? ' (' + accounts.length + '账号)' : '');
    $notify(title, todayStr(), summary);
  }
  $done();
}

// ========================= 入口 =========================
if ((typeof $request !== 'undefined' && $request) || (typeof $response !== 'undefined' && $response)) {
  hookMain();
} else if (typeof $prefs !== 'undefined' && typeof $task !== 'undefined') {
  cronMain().catch(e => {
    console.log('[unicom10010] fatal: ' + (e && e.stack ? e.stack : e));
    if (typeof $notify === 'function') {
      $notify('中国联通 任务', '执行异常', String(e && e.message ? e.message : e));
    }
    $done();
  });
}

// 供本地 Node 测试使用
if (typeof module !== 'undefined') {
  module.exports = {
    CONF,
    parseCookieStr,
    mergeCookies,
    extractCookieVal,
    loadAccounts,
    saveAccounts,
    refreshCookieViaOnLine,
    signinFlow,
    monthSignFlow,
    dailyTasksFlow,
    ttVillageFlow,
    hookMain,
    cronMain,
    pget,
    pset,
  };
}
