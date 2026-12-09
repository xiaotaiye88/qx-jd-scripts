#!/usr/bin/env python3
"""Pinduoduo Duoduo Orchard (WeChat Mini Program) automation CLI."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import random
import re
import sys
import time
from typing import Any
from urllib.parse import urlencode

import requests

DEFAULT_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
    "(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50(0x18003237) NetType/WIFI Language/zh_CN"
)
GARDEN_URL = "https://mobile.yangkeduo.com/garden_index_lz_0.html"
ORIGIN = "https://mobile.yangkeduo.com"
ACTIVITY_IDS = [
    201488, 201634, 200370, 200144, 200338, 200217, 200214,
    200250, 200251, 201763, 202003, 201011, 201816, 201089,
]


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


def extract_raw_data(html: str) -> dict[str, Any] | None:
    m = re.search(r"window\.rawData\s*=\s*\{", html)
    if not m:
        return None
    start = html.find("{", m.start())
    if start == -1:
        return None
    try:
        obj, _ = json.JSONDecoder().raw_decode(html[start:])
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def seconds_since_midnight() -> int:
    now = dt.datetime.now()
    return now.hour * 3600 + now.minute * 60 + now.second


def human_delay(min_s: float, max_s: float, scale: float = 1.0) -> None:
    if scale <= 0:
        return
    span = max(0.0, max_s - min_s)
    sec = (min_s + random.random() * span) * scale
    if sec > 0:
        time.sleep(sec)


def is_risk_error(res: dict[str, Any] | None) -> bool:
    if not isinstance(res, dict):
        return False
    if res.get("error_code") == 10018:
        return True
    msg = str(res.get("error_msg") or "")
    return any(k in msg for k in ("用户状态异常", "操作频繁", "风控"))


class PddManorClient:
    """Client for Pinduoduo WeChat Mini Program Duoduo Orchard APIs."""

    def __init__(
        self,
        cookie: str,
        anti_token: str = "",
        ua: str = DEFAULT_UA,
        timeout: int = 15,
    ) -> None:
        self.session = requests.Session()
        self.session.cookies.update(parse_cookie(cookie))
        self.anti_token = anti_token.strip()
        self.ua = ua or DEFAULT_UA
        self.timeout = timeout
        self.tubetoken = ""
        self.uid = self.session.cookies.get("pdd_user_id", "")
        self.act_201802: dict[str, Any] | None = None
        self.risk_tripped = False
        self.start_ts = time.time()

    def fetch_garden_state(self) -> dict[str, Any] | None:
        resp = self.session.get(
            GARDEN_URL,
            headers={
                "User-Agent": self.ua,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Referer": f"{ORIGIN}/",
            },
            timeout=self.timeout,
        )
        resp.raise_for_status()
        raw = extract_raw_data(resp.text)
        if not raw:
            return None
        return (
            raw.get("globalStore", {})
            .get("playerInfo", {})
            .get("user_manor_info")
        )

    def manor_post(self, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"fun_pl": 10}
        if payload:
            body.update(payload)
        if self.tubetoken:
            body["tubetoken"] = self.tubetoken

        headers = {
            "User-Agent": self.ua,
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json;charset=UTF-8",
            "Origin": ORIGIN,
            "Referer": GARDEN_URL,
        }
        if self.anti_token:
            headers["anti-token"] = self.anti_token

        params: list[tuple[str, str]] = []
        if path in ("/manor/mission/complete", "/manor/mission/complete/gain"):
            params.append(("ts", str(int(time.time() * 1000))))
        if self.uid:
            params.append(("pdduid", self.uid))
        req_url = f"{ORIGIN}/proxy/api/api{path}"
        if params:
            req_url += "?" + urlencode(params)

        resp = self.session.post(
            req_url,
            json=body,
            headers=headers,
            timeout=self.timeout,
        )
        resp.raise_for_status()
        data = resp.json()
        if isinstance(data.get("tubetoken"), str) and data["tubetoken"]:
            self.tubetoken = data["tubetoken"]
        avo = (data.get("activity_vo_map") or {}).get("201802")
        if isinstance(avo, dict):
            self.act_201802 = avo
        return data

    def _check_risk(self, res: dict[str, Any] | None) -> bool:
        if is_risk_error(res):
            self.risk_tripped = True
            return True
        return False

    def _stay_seconds(self) -> int:
        return max(5, int(time.time() - self.start_ts))

    def _claim_201802_ready(self, water: int, delay_scale: float, summary: dict[str, int]) -> int:
        if self.risk_tripped or not self.act_201802:
            return water
        for t in self.act_201802.get("sub_task_list") or []:
            if self.risk_tripped:
                break
            if not isinstance(t, dict) or int(t.get("status") or 0) != 2:
                continue
            human_delay(2.0, 3.5, delay_scale)
            res = self.manor_post(
                "/manor/common/water/gain",
                {
                    "fun_id": "wechat_app_home",
                    "type": 201802,
                    "low_end_device": "false",
                    "params": {"taskId": t.get("task_id"), "isFinalReward": False},
                },
            )
            if res.get("success"):
                if res.get("water_amount") is not None:
                    water = int(res["water_amount"])
                summary["count"] += 1
                summary["water"] += sum(int(x.get("reward_amount") or 0) for x in (res.get("reward_list") or []))
            elif self._check_risk(res):
                break
        final_vo = self.act_201802.get("final_reward") or {}
        if not self.risk_tripped and isinstance(final_vo, dict) and int(final_vo.get("status") or 0) == 2:
            human_delay(2.0, 3.5, delay_scale)
            f_res = self.manor_post(
                "/manor/common/water/gain",
                {
                    "fun_id": "wechat_app_home",
                    "type": 201802,
                    "low_end_device": "false",
                    "params": {"taskId": 1, "isFinalReward": True},
                },
            )
            if f_res.get("success"):
                if f_res.get("water_amount") is not None:
                    water = int(f_res["water_amount"])
                summary["count"] += 1
                summary["water"] += sum(int(x.get("reward_amount") or 0) for x in (f_res.get("reward_list") or []))
            else:
                self._check_risk(f_res)
        return water

    def run(
        self,
        water_times: int = 3,
        water_amount: int = 100,
        min_water: int = 200,
        do_steal: bool = True,
        do_missions: bool = True,
        do_browse: bool = True,
        dry_run: bool = False,
        delay_scale: float = 1.0,
    ) -> dict[str, Any]:
        self.start_ts = time.time()
        self.risk_tripped = False
        self.act_201802 = None

        info = self.fetch_garden_state()
        if not info or info.get("error_code") == 40001:
            return {"ok": False, "message": "登录态已失效，请重新打开微信小程序多多果园"}

        if info.get("uid"):
            self.uid = str(info["uid"])
        if info.get("tubetoken"):
            self.tubetoken = str(info["tubetoken"])
        self.act_201802 = (info.get("activity_vo_map") or {}).get("201802")

        water = int(info.get("water_amount") or 0)
        product = info.get("product") or {}
        uid = str(info.get("uid") or "")
        report: dict[str, Any] = {
            "ok": True,
            "uid": f"{uid[:4]}****" if len(uid) >= 4 else uid,
            "initial_water": water,
            "actions": [],
        }
        if dry_run:
            report["water_amount"] = water
            report["level"] = product.get("level")
            return report

        human_delay(1.5, 2.5, delay_scale)
        c201802_summary = {"count": 0, "water": 0}

        if do_missions:
            ssr_missions = info.get("mission_list") or {}
            m37265 = ssr_missions.get("37265") or {}
            if int(m37265.get("finished_count") or 0) < int(m37265.get("max_count") or 3):
                now_sec = seconds_since_midnight()
                periods = m37265.get("periodList") or []
                if any(int(p.get("start", 0)) <= now_sec <= int(p.get("end", 0)) for p in periods):
                    r = self.manor_post(
                        "/manor/mission/complete",
                        {
                            "mission_type": 37265,
                            "fun_id": "wechat_app_home",
                            "store_to_water_bag": False,
                            "biz_ext_map": {
                                "bag_type": 1,
                                "already_complete_scan": False,
                                "is_ui_plus_complete": False,
                            },
                        },
                    )
                    if r.get("result") is True:
                        if r.get("water_amount") is not None:
                            water = int(r["water_amount"])
                        report["actions"].append(f"三餐领水 +{r.get('reward_amount', 0)}g")
                    elif r.get("error_msg") or r.get("error_code"):
                        self._check_risk(r)
                        report["actions"].append(f"三餐领水失败: {r.get('error_msg') or r.get('error_code')}")
                    human_delay(2.0, 3.5, delay_scale)

            act200263 = (info.get("activity_vo_map") or {}).get("200263") or {}
            if not self.risk_tripped and int(act200263.get("status") or 0) == 1:
                gr = self.manor_post(
                    "/manor/common/water/gain",
                    {
                        "fun_id": "wechat_app_home",
                        "type": 200263,
                        "low_end_device": "false",
                        "params": {"operation_type": 1, "operation_channel": 5},
                    },
                )
                if gr.get("success"):
                    gained = sum(int(x.get("reward_amount") or 0) for x in (gr.get("reward_list") or []))
                    if gr.get("water_amount") is not None:
                        water = int(gr["water_amount"])
                    report["actions"].append(f"气泡领水 +{gained}g")
                elif gr.get("error_msg") or gr.get("error_code"):
                    self._check_risk(gr)
                    report["actions"].append(f"气泡领水失败: {gr.get('error_msg') or gr.get('error_code')}")
                human_delay(2.0, 3.5, delay_scale)

            now_epoch = int(time.time())
            m36069 = ssr_missions.get("36069") or {}
            if (
                not self.risk_tripped
                and m36069
                and int(m36069.get("finished_count") or 0) < int(m36069.get("max_count") or 1)
                and int(m36069.get("unified_status") or 0) == 200
            ):
                r36069 = self.manor_post("/manor/mission/complete", {"mission_type": 36069})
                if r36069.get("result") is True:
                    report["actions"].append("每日打卡完成")
                else:
                    self._check_risk(r36069)
                human_delay(2.0, 3.5, delay_scale)

            m37210 = ssr_missions.get("37210") or {}
            if (
                not self.risk_tripped
                and m37210
                and int(m37210.get("finished_count") or 0) < int(m37210.get("max_count") or 3)
                and int(m37210.get("unified_status") or 0) == 200
                and int(m37210.get("next_available_time") or 0) <= now_epoch
            ):
                r37210 = self.manor_post(
                    "/manor/mission/complete/gain",
                    {"mission_type": 37210, "gain_time": 1, "no_reward": False, "store_to_water_bag": False},
                )
                if not self._check_risk(r37210) and r37210.get("reward_list"):
                    fert = sum(int(x.get("reward_amount") or 0) for x in r37210["reward_list"])
                    report["actions"].append(f"免费化肥 +{fert}")
                human_delay(2.0, 3.5, delay_scale)

            m36155 = ssr_missions.get("36155") or {}
            if (
                not self.risk_tripped
                and m36155
                and int(m36155.get("finished_count") or 0) < int(m36155.get("max_count") or 3)
                and int(m36155.get("unified_status") or 0) == 200
                and int(m36155.get("next_available_time") or 0) <= now_epoch
            ):
                r36155 = self.manor_post(
                    "/manor/mission/complete/gain",
                    {
                        "mission_type": 36155,
                        "gain_time": 1,
                        "no_reward": False,
                        "store_to_water_bag": False,
                        "extra_info_map": {},
                    },
                )
                if not self._check_risk(r36155) and r36155.get("reward_list"):
                    free_w = sum(int(x.get("reward_amount") or 0) for x in r36155["reward_list"])
                    if r36155.get("water_amount") is not None:
                        water = int(r36155["water_amount"])
                    report["actions"].append(f"免费水滴 +{free_w}g")
                human_delay(2.0, 3.5, delay_scale)

            if not self.risk_tripped:
                ml_res = self.manor_post(
                    "/manor/mission/list",
                    {
                        "mission_types": [],
                        "source": "WATER_LIST_ICON",
                        "activity_id_list": ACTIVITY_IDS,
                        "fun_id": "wechat_app_home",
                        "lower_end_device": False,
                    },
                )
                if not self._check_risk(ml_res):
                    m201763 = (
                        ((ml_res.get("activity_vo_map") or {}).get("201763") or {}).get("mission_list")
                        or ((info.get("activity_vo_map") or {}).get("201763") or {}).get("mission_list")
                        or {}
                    )
                    tank_cnt = 0
                    tank_water = 0
                    for mk, mv in m201763.items():
                        if self.risk_tripped:
                            break
                        if not mv or not mk.isdigit():
                            continue
                        ready = int(mv.get("unified_status") or 0) == 300 or int(mv.get("finished_count") or 0) > int(mv.get("drawed_count") or 0)
                        if not ready:
                            continue
                        human_delay(2.0, 3.5, delay_scale)
                        gr_tank = self.manor_post("/manor/water/gain", {"activity_id": 201763, "mission_type": int(mk)})
                        if self._check_risk(gr_tank):
                            break
                        if gr_tank.get("reward_list"):
                            tank_cnt += 1
                            tank_water += sum(int(x.get("reward_amount") or 0) for x in gr_tank["reward_list"])
                            if gr_tank.get("water_amount") is not None:
                                water = int(gr_tank["water_amount"])
                    if tank_cnt:
                        report["actions"].append(f"储水罐 {tank_cnt} 项 (+{tank_water})")

                    candidates: list[int] = []
                    other_maps = [ml_res.get("mission_list") or {}] + [
                        (avo or {}).get("mission_list") or {}
                        for ak, avo in (ml_res.get("activity_vo_map") or {}).items()
                        if ak not in ("201763", "201802")
                    ]
                    for m_map in other_maps:
                        for mk, mv in m_map.items():
                            if mv and int(mv.get("finished_count") or 0) > int(mv.get("drawed_count") or 0):
                                if mk.isdigit():
                                    candidates.append(int(mk))

                    claimed_cnt = 0
                    for m_type in candidates:
                        if self.risk_tripped:
                            break
                        human_delay(2.0, 3.5, delay_scale)
                        cr = self.manor_post(
                            "/manor/mission/complete",
                            {"mission_type": m_type, "fun_id": "wechat_app_home", "store_to_water_bag": False},
                        )
                        if self._check_risk(cr):
                            break
                        if cr.get("result"):
                            claimed_cnt += 1
                            if cr.get("water_amount") is not None:
                                water = int(cr["water_amount"])
                    if claimed_cnt:
                        report["actions"].append(f"达标任务 {claimed_cnt} 项")

            water = self._claim_201802_ready(water, delay_scale, c201802_summary)

        watered = 0
        if not self.risk_tripped:
            for i in range(max(0, water_times)):
                if water - water_amount < min_water:
                    break
                if i > 0:
                    human_delay(2.5, 4.5, delay_scale)
                wr = self.manor_post(
                    "/manor/water/cost",
                    {
                        "screen_token": "",
                        "atw": i > 0,
                        "location_auth": False,
                        "last_stay_time": self._stay_seconds(),
                        "can_trigger_random_mission": False,
                        "product_scene": 0,
                        "minor": False,
                        "mission_type": 0,
                        "cost_water_amount": water_amount,
                        "merge_cost": True,
                        "fun_id": "wechat_app_home",
                        "lower_end_device": False,
                        "cost_water_competition_in_scene_icon": False,
                        "is_small_screen": True,
                    },
                )
                if wr.get("error_code") or wr.get("error_msg"):
                    self._check_risk(wr)
                    report["actions"].append(f"浇水受阻: {wr.get('error_msg') or wr.get('error_code')}")
                    break
                watered += 1
                if wr.get("now_water_amount") is not None:
                    water = int(wr["now_water_amount"])
                if wr.get("product"):
                    product = wr["product"]
            if watered:
                report["actions"].append(f"浇水 {watered} 次 (-{watered * water_amount}g)")
            if do_missions and not self.risk_tripped:
                water = self._claim_201802_ready(water, delay_scale, c201802_summary)

        if do_missions and do_browse and not self.risk_tripped and self.act_201802:
            browse_task = next(
                (
                    t
                    for t in (self.act_201802.get("sub_task_list") or [])
                    if isinstance(t, dict)
                    and int(t.get("gain_type") or 0) == 3
                    and int(t.get("status") or 0) == 1
                    and 0 < int(t.get("target_scan_second") or 0) <= 30
                ),
                None,
            )
            if browse_task:
                target_sec = int(browse_task.get("target_scan_second") or 30)
                human_delay(target_sec + 1.5, target_sec + 3.0, delay_scale)
                br = self.manor_post(
                    "/manor/common/water/gain",
                    {
                        "type": 201802,
                        "params": {"taskId": browse_task.get("task_id"), "isFinalReward": False},
                        "page_sn": "11051",
                    },
                )
                if br.get("success"):
                    if br.get("water_amount") is not None:
                        water = int(br["water_amount"])
                    gained_b = sum(int(x.get("reward_amount") or 0) for x in (br.get("reward_list") or []))
                    report["actions"].append(f"闯关浏览 +{gained_b}g")
                    water = self._claim_201802_ready(water, delay_scale, c201802_summary)
                else:
                    self._check_risk(br)

        if c201802_summary["count"] > 0:
            report["actions"].append(f"闯关领水 {c201802_summary['count']} 项 (+{c201802_summary['water']}g)")

        if do_steal and not self.risk_tripped:
            human_delay(2.0, 3.5, delay_scale)
            fr = self.manor_post("/manor-query/friend/list/page", {"page_num": 1})
            if not self._check_risk(fr):
                targets = [
                    f for f in (fr.get("friend_list") or [])
                    if f.get("uid") and int((f.get("steal_water_status") or {}).get("status") or 0) == 2
                ]
                stolen = 0
                for f in targets[:2]:
                    human_delay(2.5, 4.0, delay_scale)
                    sr = self.manor_post("/manor/steal/water", {"friend_uid": f["uid"], "dog_status": 1})
                    if sr.get("error_code") or sr.get("error_msg"):
                        self._check_risk(sr)
                        break
                    stolen += int(sr.get("steal_amount") or sr.get("real_steal_friend_water") or 0)
                    if sr.get("water_amount") is not None:
                        water = int(sr["water_amount"])
                    if sr.get("left_can_steal_count") is not None and int(sr["left_can_steal_count"]) <= 0:
                        break
                if stolen:
                    report["actions"].append(f"好友偷水 +{stolen}g")

        report["risk_tripped"] = self.risk_tripped
        report["final_water"] = water
        report["level"] = product.get("level")
        hv = product.get("limited_time_harvesting_period_vo") or {}
        if float(hv.get("target_weight") or 0) > 0:
            report["progress"] = f"果重 {float(hv.get('current_weight') or 0):.2f}/{hv.get('target_weight')}斤"
        else:
            report["progress"] = f"{product.get('level_own_amount', 0)}/{product.get('level_amount', 0)}"
        return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="拼多多多多果园（微信小程序版）自动化脚本")
    parser.add_argument("--cookie", help="mobile.yangkeduo.com Cookie（默认读取 PDD_COOKIE）")
    parser.add_argument("--anti-token", help="请求头 anti-token（默认读取 PDD_ANTI_TOKEN）")
    parser.add_argument("--water-times", type=int, default=3, help="浇水次数（默认 3）")
    parser.add_argument("--water-amount", type=int, default=100, help="单次浇水量（默认 100）")
    parser.add_argument("--min-water", type=int, default=200, help="保留最低水滴（默认 200）")
    parser.add_argument("--no-steal", action="store_true", help="跳过好友偷水")
    parser.add_argument("--no-missions", action="store_true", help="跳过三餐/水壶/任务领取")
    parser.add_argument("--no-browse", action="store_true", help="跳过201802 30秒浏览领水")
    parser.add_argument("--dry-run", action="store_true", help="只读查询状态，不浇水不领水")
    parser.add_argument("--json", action="store_true", help="输出 JSON 格式结果")
    args = parser.parse_args(argv)

    cookie = (args.cookie or os.environ.get("PDD_COOKIE", "")).strip()
    if not cookie:
        print("[错误] 未提供 --cookie 或环境变量 PDD_COOKIE", file=sys.stderr)
        return 1

    anti = (args.anti_token or os.environ.get("PDD_ANTI_TOKEN", "")).strip()
    client = PddManorClient(cookie=cookie, anti_token=anti)
    res = client.run(
        water_times=args.water_times,
        water_amount=args.water_amount,
        min_water=args.min_water,
        do_steal=not args.no_steal,
        do_missions=not args.no_missions,
        do_browse=not args.no_browse,
        dry_run=args.dry_run,
    )

    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print("=== 拼多多果园 ===", res)

    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
