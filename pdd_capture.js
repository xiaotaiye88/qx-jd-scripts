/**
 * 拼多多 MITM 抓包辅助脚本 (Quantumult X script-request-header)
 * 只做被动日志与生效提示，不修改任何请求内容。
 */

function getHeader(headers, name) {
  const target = name.toLowerCase();
  for (const k of Object.keys(headers || {})) {
    if (k.toLowerCase() === target) return headers[k];
  }
  return '';
}

function pget(key) {
  try {
    if (typeof $prefs.valueForKey === 'function') return $prefs.valueForKey(key);
    if (typeof $prefs.getValueForKey === 'function') return $prefs.getValueForKey(key);
  } catch (e) {}
  return null;
}

function pset(key, val) {
  try { $prefs.setValueForKey(String(val), key); } catch (e) {}
}

try {
  const url = ($request && $request.url) || '';
  const headers = ($request && $request.headers) || {};
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
  console.log('[pdd_capture] MITM active: ' + path);

  let token = getHeader(headers, 'accesstoken') || '';
  if (!token) {
    const ck = getHeader(headers, 'cookie') || '';
    const m = ck.match(/(?:^|;\s*)PDDAccessToken=([^;]+)/);
    if (m) token = m[1];
  }

  if (token) {
    const prev = pget('pdd_access_token');
    if (prev !== token) {
      pset('pdd_access_token', token);
      if (typeof $notify === 'function') {
        $notify('拼多多 MITM 已生效', '已捕获到业务请求', '继续完成种树/打卡/领积分后导出 HAR 即可');
      }
    }
  }
} catch (e) {
  console.log('[pdd_capture] err: ' + (e && e.message ? e.message : e));
}

$done({});
