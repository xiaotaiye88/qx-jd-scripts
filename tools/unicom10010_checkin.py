#!/usr/bin/env python3
"""China Unicom (10010) daily check-in, month sign, daily tasks, and Tongtong Village automation."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import time
from typing import Any
from urllib.parse import quote

import requests

H5_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Mobile/15E148 unicom{version:iphone_c@13.0200}"
)
APP_UA = (
    "ChinaUnicom4.x/13.2 (com.chinaunicom.mobilebusiness; build:26; iOS 17.0.0) "
    "Alamofire/4.7.3 unicom{version:iphone_c@13.0200}"
)
SIGNIN_REFERER = "https://img.client.10010.com/SigininApp/index.html?cdncachetime=2994640&channel="
TT_REFERER = "https://epay.10010.com/cu-ca-game-web/index.html"
ONLINE_URL = "https://loginxx.10010.com/mobileService/onLine.htm"
TT_CHANNEL = "225"


def parse_cookie(cookie_str: str) -> dict[str, str]:
    jar: dict[str, str] = {}
    for part in cookie_str.split(";"):
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        k = k.strip()
        if k:
            jar[k] = v.strip()
    return jar


def mask_mobile(val: str) -> str:
    if re.fullmatch(r"1\d{10}", val):
        return f"{val[:3]}****{val[7:]}"
    return val or "未知账号"


def same_day_ms(ts_a: int | float, ts_b: int | float) -> bool:
    da = dt.datetime.fromtimestamp(float(ts_a) / 1000.0).date()
    db = dt.datetime.fromtimestamp(float(ts_b) / 1000.0).date()
    return da == db


class UnicomClient:
    """Client for China Unicom H5 check-in, tasks, and Tongtong Village."""

    def __init__(
        self,
        cookie: str,
        online_body: str = "",
        imei: str = "",
        timeout: int = 15,
    ) -> None:
        self.session = requests.Session()
        self.session.cookies.update(parse_cookie(cookie))
        self.online_body = online_body.strip()
        self.imei = imei.strip()
        self.timeout = timeout

    def _act_headers(self) -> dict[str, str]:
        return {
            "User-Agent": H5_UA,
            "Accept": "application/json, text/plain, */*",
            "Origin": "https://img.client.10010.com",
            "Referer": SIGNIN_REFERER,
        }

    def refresh_online(self) -> bool:
        if not self.online_body:
            return False
        body = re.sub(r"(^|&)reqtime=\d+", rf"\g<1>reqtime={int(time.time() * 1000)}", self.online_body)
        resp = self.session.post(
            ONLINE_URL,
            data=body,
            headers={
                "User-Agent": APP_UA,
                "Accept": "*/*",
                "Content-Type": "application/x-www-form-urlencoded",
            },
            timeout=self.timeout,
        )
        resp.raise_for_status()
        data = resp.json()
        if str(data.get("code")) == "0" and data.get("token_online"):
            self.online_body = re.sub(
                r"(^|&)token_online=[^&]*",
                rf"\g<1>token_online={quote(str(data['token_online']), safe='')}",
                body,
            )
            return True
        return False

    def run_signin(self, dry_run: bool = False) -> dict[str, Any]:
        cont = self.session.get(
            "https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getContinuous",
            params={"taskId": "", "channel": "shouye", "imei": self.imei},
            headers=self._act_headers(),
            timeout=self.timeout,
        ).json()
        if cont.get("code") != "0000":
            return {"ok": False, "message": f"Cookie 可能已失效 ({cont.get('desc') or cont.get('code')})"}

        d = cont.get("data") or {}
        if d.get("todayIsSignIn") == "y":
            status = "今日已签"
        elif dry_run:
            status = "[dry-run] 未触发签到"
        else:
            sr = self.session.post(
                "https://activity.10010.com/sixPalaceGridTurntableLottery/signin/daySign",
                headers=self._act_headers(),
                timeout=self.timeout,
            ).json()
            if sr.get("code") != "0000":
                sr = self.session.post(
                    "https://act.10010.com/SigninApp/signin/daySign",
                    headers=self._act_headers(),
                    timeout=self.timeout,
                ).json()
            if sr.get("code") == "0000" or sr.get("status") == "0000":
                sd = sr.get("data") or {}
                prize = sd.get("prizeName") or sd.get("prizeCount") or ""
                status = f"签到成功 ({prize})" if prize else "签到成功"
            else:
                status = f"签到失败 ({sr.get('desc') or sr.get('msg') or sr.get('code')})"

        ig = self.session.get(
            "https://activity.10010.com/sixPalaceGridTurntableLottery/signin/getIntegral",
            headers=self._act_headers(),
            timeout=self.timeout,
        ).json()
        integral = (ig.get("data") or {}).get("integralTotal", "")
        return {
            "ok": True,
            "status": status,
            "continue_days": d.get("continueCountCur") or d.get("continueCount") or "",
            "integral": integral,
        }

    def run_month_sign(self, dry_run: bool = False) -> list[str]:
        res = self.session.get(
            "https://activity.10010.com/sixPalaceGridTurntableLottery/floor/getMonthSign",
            headers=self._act_headers(),
            timeout=self.timeout,
        ).json()
        if res.get("code") != "0000":
            return []
        claimed: list[str] = []
        for item in (res.get("data") or {}).get("taskList") or []:
            if str(item.get("taskStatus")) == "1" and item.get("taskId") and item.get("id"):
                if dry_run:
                    claimed.append(f"[dry-run] 可领 {item.get('taskName')}")
                    continue
                rw = self.session.get(
                    "https://activity.10010.com/sixPalaceGridTurntableLottery/task/getTaskReward",
                    params={"taskId": item["taskId"], "taskType": "30", "id": item["id"]},
                    headers=self._act_headers(),
                    timeout=self.timeout,
                ).json()
                if rw.get("code") == "0000":
                    rwd = rw.get("data") or {}
                    p = f"{rwd.get('prizeName', '')}{rwd.get('prizeNameRed') or rwd.get('prizeCount') or ''}"
                    claimed.append(f"{item.get('taskName', '月签礼')}: {p or '已领取'}")
        return claimed

    def run_daily_tasks(self, dry_run: bool = False) -> dict[str, Any]:
        task_map: dict[str, dict[str, Any]] = {}
        for t in ("0", "1"):
            r = self.session.get(
                "https://activity.10010.com/sixPalaceGridTurntableLottery/task/taskList",
                params={"type": t},
                headers=self._act_headers(),
                timeout=self.timeout,
            ).json()
            for item in (r.get("data") or {}).get("taskList") or []:
                if item.get("id"):
                    task_map[item["id"]] = item

        rewards: list[str] = []
        done_count = 0
        pending_count = 0
        for task in task_map.values():
            st = str(task.get("taskState") or "")
            if st == "3":
                done_count += 1
                continue
            pending_count += 1
            if dry_run:
                continue
            can_claim = st == "0"
            if st == "1":
                comp = self.session.get(
                    "https://activity.10010.com/sixPalaceGridTurntableLottery/task/completeTask",
                    params={"taskId": task["id"], "orderId": "", "systemCode": "QDQD"},
                    headers=self._act_headers(),
                    timeout=self.timeout,
                ).json()
                if comp.get("code") == "0000":
                    can_claim = True
                    time.sleep(0.4)
            if can_claim:
                rw = self.session.get(
                    "https://activity.10010.com/sixPalaceGridTurntableLottery/task/getTaskReward",
                    params={"taskId": task["id"]},
                    headers=self._act_headers(),
                    timeout=self.timeout,
                ).json()
                if rw.get("code") == "0000" and rw.get("data"):
                    rwd = rw["data"]
                    desc = f"{rwd.get('prizeName', '')}{rwd.get('prizeNameRed') or rwd.get('prizeCount') or ''}"
                    rewards.append(desc or task.get("taskName") or "已领")
        return {
            "total": len(task_map),
            "already_done": done_count,
            "pending": pending_count,
            "rewards": rewards,
        }

    def run_tt_village(self, dry_run: bool = False, auto_charge: bool = True) -> dict[str, Any]:
        epay_headers = {
            "User-Agent": H5_UA,
            "Accept": "application/json, text/plain, */*",
            "Origin": "https://epay.10010.com",
            "Referer": TT_REFERER,
        }
        s1 = self.session.post(
            f"https://epay.10010.com/cu-ca-app-front/v1/login/ttGame?channel={TT_CHANNEL}&rptId=",
            json={"unicomTokenId": ""},
            headers=epay_headers,
            timeout=self.timeout,
        ).json()

        if str(s1.get("code")) == "4003" and isinstance(s1.get("data"), str):
            html = self.session.get(s1["data"], headers={"User-Agent": H5_UA}, timeout=self.timeout).text
            m = re.search(r'var\s+token\s*=\s*["\']([^"\']+)["\']', html)
            if not m:
                return {"ok": False, "message": "woauth2 页面未找到 token"}
            hop1 = self.session.get(
                "https://epay.10010.com/woauth2/after-collected-device-digest",
                params={
                    "deviceDigestTraceId": "",
                    "deviceDigestTokenId": "",
                    "token": m.group(1),
                    "source": "app_sjyyt",
                },
                headers={"User-Agent": H5_UA},
                allow_redirects=False,
                timeout=self.timeout,
            )
            loc = hop1.headers.get("Location", "")
            for _ in range(4):
                if not loc:
                    break
                r_hop = self.session.get(
                    loc, headers={"User-Agent": H5_UA}, allow_redirects=False, timeout=self.timeout
                )
                loc = r_hop.headers.get("Location", "")
            self.session.post(
                f"https://epay.10010.com/cu-ca-app-front/v1/login/ttGame?channel={TT_CHANNEL}&rptId=",
                json={"unicomTokenId": ""},
                headers=epay_headers,
                timeout=self.timeout,
            )

        login_res = self.session.post(
            "https://epay.10010.com/cu-ca-game-front/user/v1/login",
            json={"channel": TT_CHANNEL},
            headers=epay_headers,
            timeout=self.timeout,
        ).json()
        if login_res.get("code") != 0 or not login_res.get("token"):
            return {"ok": False, "message": f"通通乡村登录失败 ({login_res.get('msg') or login_res.get('code')})"}

        user_id = login_res["data"]["userId"]
        auth_token = login_res["token"]
        charge_lv = login_res["data"].get("chargeLevel") or {}
        carbon_num = int(charge_lv.get("carbonNum") or 0)
        land_count = int(charge_lv.get("land") or 4)

        def tt_post(path: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
            body = {"userId": user_id, "channel": TT_CHANNEL}
            if payload:
                body.update(payload)
            return self.session.post(
                f"https://epay.10010.com/cu-ca-game-front{path}",
                json=body,
                headers={**epay_headers, "Authorization": auth_token},
                timeout=self.timeout,
            ).json()

        if dry_run:
            return {"ok": True, "dry_run": True, "carbon_num": carbon_num, "lands": land_count}

        stats: list[str] = []
        si = tt_post("/client/v1/sign/info")
        sign_code = (si.get("data") or {}).get("signinCode")
        if sign_code:
            su = tt_post("/client/v1/sign/user", {"code": sign_code})
            last_t = (su.get("data") or {}).get("lastSigninTime")
            if last_t and same_day_ms(su.get("serverTime", time.time() * 1000), last_t):
                stats.append("签到✓")
            else:
                sr = tt_post("/client/v1/sign/signIn", {"code": sign_code})
                stats.append("签到🎉" if sr.get("code") == 0 else "签到✗")

        st = tt_post("/user/v1/start")
        ans = (st.get("data") or {}).get("answerNo")
        if st.get("code") == 0 and ans:
            fn = tt_post("/user/v1/finish", {"answerNo": ans})
            if fn.get("code") == 0:
                stats.append("分类+50g")

        def claim_tasks() -> tuple[int, int]:
            claimed_cnt = 0
            gain = 0
            tl = tt_post("/client/v1/task/list")
            for grp in tl.get("data") or []:
                for t in grp.get("taskList") or []:
                    if t.get("taskStatus") == "UNDO" and t.get("taskType") == "GAME" and t.get("jumpUrl"):
                        tt_post("/client/v1/task/do", {"taskId": t["taskCode"]})
                        fin = tt_post("/client/v1/task/finish", {"taskId": t["taskCode"]})
                        if fin.get("code") == 0:
                            claimed_cnt += 1
                            gain += int(t.get("carbonEnergyAmount") or 0)
                    elif t.get("taskStatus") == "UNCLA":
                        fin = tt_post("/client/v1/task/finish", {"taskId": t["taskCode"]})
                        if fin.get("code") == 0:
                            claimed_cnt += 1
                            gain += int(t.get("carbonEnergyAmount") or 0)
            return claimed_cnt, gain

        c1, g1 = claim_tasks()
        carbon_num += g1

        balls = tt_post("/plant/v1/chargeRecords", {"land": -1})
        if any(int(b.get("status", 0)) == 2 for b in (balls.get("data") or [])):
            ra = tt_post("/plant/v1/recordAward", {"land": -1})
            if ra.get("code") == 0:
                stats.append("收球✓")

        lands = tt_post("/plant/v1/user", {"land": land_count}).get("data") or []
        harvested = 0
        grow_lands: list[dict[str, Any]] = []
        for land in lands:
            plant = land.get("plant") or {}
            if int(land.get("status", 0)) == 2 and plant.get("plantId"):
                hv = tt_post("/plant/v1/harvest", {"landIndex": land["landIndex"], "plantId": plant["plantId"]})
                if hv.get("code") == 0:
                    harvested += 1
            elif int(land.get("status", 0)) == 3 and plant.get("plantId"):
                grow_lands.append(land)
        if harvested:
            stats.append(f"收获{harvested}块")

        if auto_charge and grow_lands and carbon_num >= 50:
            charged = 0
            for i in range(12):
                if carbon_num < 50:
                    break
                target = grow_lands[i % len(grow_lands)]
                ch = tt_post(
                    "/plant/v1/charge",
                    {"landIndex": target["landIndex"], "plantId": target["plant"]["plantId"], "mock": None},
                )
                if ch.get("code") != 0:
                    break
                charged += 1
                carbon_num -= 50
            if charged:
                stats.append(f"充能{charged}次")

        c2, g2 = claim_tasks()
        carbon_num += g2
        if c1 + c2 > 0:
            stats.append(f"任务+{c1 + c2}")

        return {"ok": True, "stats": stats, "carbon_num": carbon_num}


def split_multi(raw: str) -> list[str]:
    """Split multi-account cookies/bodies separated by '@' or newlines."""
    if not raw:
        return []
    return [part.strip() for part in re.split(r"[\r\n@]+", raw) if part.strip()]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="中国联通（10010）每日签到、月签、任务与通通乡村自动化脚本")
    parser.add_argument("--cookie", help="包含 ecs_token 的联通 Cookie（支持 @ 或换行分隔多账号，默认读取 UNICOM_COOKIE）")
    parser.add_argument("--online-body", help="onLine.htm 续期表单体（多账号可用 @ 或换行对齐，默认读取 UNICOM_ONLINE_BODY）")
    parser.add_argument("--imei", help="设备 imei（多账号可用 @ 或换行对齐，默认读取 UNICOM_IMEI）")
    parser.add_argument("--dry-run", action="store_true", help="仅查询状态，不执行签到/任务/充能")
    parser.add_argument("--no-tasks", action="store_true", help="跳过签到页每日任务")
    parser.add_argument("--no-ttvillage", action="store_true", help="跳过通通乡村活动")
    parser.add_argument("--no-charge", action="store_true", help="通通乡村不自动充能")
    parser.add_argument("--json", action="store_true", help="输出 JSON 格式结果")
    args = parser.parse_args(argv)

    cookies = split_multi(args.cookie or os.environ.get("UNICOM_COOKIE", ""))
    if not cookies:
        print("[错误] 未提供 --cookie 或环境变量 UNICOM_COOKIE", file=sys.stderr)
        return 1

    online_bodies = split_multi(args.online_body or os.environ.get("UNICOM_ONLINE_BODY", ""))
    imeis = split_multi(args.imei or os.environ.get("UNICOM_IMEI", ""))

    reports: list[dict[str, Any]] = []
    all_ok = True
    for idx, cookie in enumerate(cookies):
        if idx > 0:
            time.sleep(1.5)
        online_body = online_bodies[idx] if idx < len(online_bodies) else (online_bodies[0] if len(online_bodies) == 1 else "")
        imei = imeis[idx] if idx < len(imeis) else (imeis[0] if len(imeis) == 1 else "")

        client = UnicomClient(cookie=cookie, online_body=online_body, imei=imei)
        if online_body:
            try:
                client.refresh_online()
            except Exception as exc:  # noqa: BLE001
                print(f"[警告] 账号#{idx + 1} onLine 刷新失败: {exc}", file=sys.stderr)

        jar = parse_cookie(cookie)
        acct = mask_mobile(jar.get("c_mobile") or jar.get("u_account") or "")
        signin_res = client.run_signin(dry_run=args.dry_run)
        report: dict[str, Any] = {"account": acct, "signin": signin_res}

        if signin_res.get("ok"):
            report["month_sign"] = client.run_month_sign(dry_run=args.dry_run)
            if not args.no_tasks:
                report["daily_tasks"] = client.run_daily_tasks(dry_run=args.dry_run)
            if not args.no_ttvillage:
                report["tt_village"] = client.run_tt_village(
                    dry_run=args.dry_run,
                    auto_charge=not args.no_charge,
                )
        else:
            all_ok = False
        reports.append(report)

    if args.json:
        print(json.dumps(reports[0] if len(reports) == 1 else reports, ensure_ascii=False, indent=2))
    else:
        for report in reports:
            acct = report["account"]
            print(f"=== 中国联通 ({acct}) ===")
            print("  签到:", report["signin"])
            if "month_sign" in report and report["month_sign"]:
                print("  月签礼:", report["month_sign"])
            if "daily_tasks" in report:
                print("  每日任务:", report["daily_tasks"])
            if "tt_village" in report:
                print("  通通乡村:", report["tt_village"])

    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
