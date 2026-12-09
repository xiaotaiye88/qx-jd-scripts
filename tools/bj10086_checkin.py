#!/usr/bin/env python3
"""China Mobile (Beijing Mobile H5) daily check-in and reward automation."""

from __future__ import annotations

import argparse
import base64
import json
import logging
import os
import secrets
import sys
import time
from pathlib import Path
from typing import Any

import requests
from Crypto.Cipher import AES, PKCS1_v1_5
from Crypto.PublicKey import RSA
from Crypto.Util.Padding import pad

BASE_URL = "https://h5.bj.10086.cn"
REFERER = (
    "https://h5.bj.10086.cn/cmcc_app/checkin/index.html"
    "?channelId=P00000132551&yx=1391563124"
)
USER_AGENT = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) "
    "Mobile/15E148/wkwebview leadeon/12.5.8/CMCCIT"
)
RSA_PUBLIC_KEY_B64 = (
    "MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBAKogSB6OTVba4Ux3FB4pEH0nfGVoIbb2"
    "hmufjy6UjZi1Q2Uay/qJ41XUBqUs6JHc6d0tBL6Jo19aWOmJnYdJzakCAwEAAQ=="
)

ERROR_CODES: dict[str, str] = {
    "-99999": "Token 已失效或未登录，请重新获取 token",
    "-114": "今日已签到",
    "-115": "没有补签卡",
    "-100": "活动已结束",
    "-101": "活动已结束",
    "-103": "活动已结束",
    "-102": "活动未开始",
    "-1": "活动太火爆，请稍后再试",
    "-60007": "活动太火爆，请稍后再试",
}

_RSA_KEY = RSA.import_key(base64.b64decode(RSA_PUBLIC_KEY_B64))
logger = logging.getLogger("cmcc_checkin")


def generate_aes_key() -> str:
    """Generate a 16-character lowercase hex AES key matching frontend Rc()."""
    return "".join(secrets.choice("0123456789abcdef") for _ in range(16))


def encrypt_rsa_leaf(aes_key: str) -> str:
    """Encrypt the 16-char AES key with the 512-bit RSA public key (PKCS#1 v1.5)."""
    cipher = PKCS1_v1_5.new(_RSA_KEY)
    encrypted = cipher.encrypt(aes_key.encode("utf-8"))
    return base64.b64encode(encrypted).decode("ascii")


def encrypt_aes_ecb(plaintext: str, aes_key: str) -> str:
    """Encrypt UTF-8 plaintext with AES-128-ECB and PKCS#7 padding."""
    cipher = AES.new(aes_key.encode("utf-8"), AES.MODE_ECB)
    encrypted = cipher.encrypt(pad(plaintext.encode("utf-8"), AES.block_size))
    return base64.b64encode(encrypted).decode("ascii")


def build_zsy_headers(sign_plain: str, aes_key: str | None = None) -> dict[str, str]:
    """Build `leaf` and `sign` headers required by ActSignZsy2026 endpoints."""
    key = aes_key or generate_aes_key()
    return {
        "leaf": encrypt_rsa_leaf(key),
        "sign": encrypt_aes_ecb(sign_plain, key),
    }


def explain_result(res: dict[str, Any]) -> str:
    """Return a human-readable message for an API response dict."""
    code = str(res.get("result", ""))
    if code in ERROR_CODES:
        return f"{ERROR_CODES[code]} (result={code})"
    errmsg = res.get("errmsg") or res.get("msg") or ""
    return f"{errmsg} (result={code})" if errmsg else f"result={code}"


def _format_prizelist(prizelist: list[dict[str, Any]] | None) -> list[str]:
    """Extract non-empty prize descriptions from a prizelist payload."""
    if not prizelist:
        return []
    items: list[str] = []
    for p in prizelist:
        if str(p.get("prizeType", "")) == "5":
            continue
        name = p.get("prizeDesc") or p.get("prizeName") or str(p.get("prizeId", "未知奖品"))
        items.append(str(name))
    return items


class CmccCheckinClient:
    """HTTP client for Beijing China Mobile H5 check-in and reward endpoints."""

    def __init__(
        self,
        token: str,
        constid: str = "",
        session: requests.Session | None = None,
        timeout: int = 15,
    ) -> None:
        self.token = token.strip()
        self.constid = constid.strip()
        self.timeout = timeout
        self.session = session or requests.Session()
        self.base_headers = {
            "Accept": "application/json, text/plain, */*",
            "Origin": BASE_URL,
            "Referer": REFERER,
            "User-Agent": USER_AGENT,
        }

    @staticmethod
    def _ts() -> int:
        return int(time.time() * 1000)

    def _request(
        self,
        method: str,
        path: str,
        params: dict[str, Any] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        url = f"{BASE_URL}{path}"
        query = dict(params or {})
        query.setdefault("transactionid", self._ts())
        query.setdefault("token", self.token)
        headers = dict(self.base_headers)
        if extra_headers:
            headers.update(extra_headers)
        resp = self.session.request(
            method=method.upper(),
            url=url,
            params=query,
            headers=headers,
            timeout=self.timeout,
        )
        resp.raise_for_status()
        return resp.json()

    @classmethod
    def exchange_sso_token(
        cls,
        sso_token: str,
        session: requests.Session | None = None,
        timeout: int = 15,
    ) -> dict[str, Any]:
        """Exchange a one-time `YZsidssolg...` token for a `userToken` via uniTokenValidateH5."""
        sess = session or requests.Session()
        resp = sess.get(
            f"{BASE_URL}/ActivityUnifyLogin/uniTokenValidateH5",
            params={"token": sso_token.strip()},
            headers={
                "Accept": "application/json, text/plain, */*",
                "Referer": REFERER,
                "User-Agent": USER_AGENT,
            },
            timeout=timeout,
        )
        resp.raise_for_status()
        data = resp.json()
        if str(data.get("result")) != "0" or not data.get("token"):
            raise RuntimeError(f"SSO token exchange failed: {explain_result(data)}")
        return data

    def get_sign_in(self) -> dict[str, Any]:
        """Query daily check-in status."""
        return self._request("POST", "/ActSignIn2023/getSignIn/JT/ActSignIn2023JT")

    def do_sign_in(self) -> dict[str, Any]:
        """Execute daily check-in (`type=sign`)."""
        params: dict[str, Any] = {"type": "sign", "constid": self.constid}
        return self._request("POST", "/ActSignIn2023/doPrize/JT/ActSignIn2023JT", params=params)

    def get_zsy_main(self) -> dict[str, Any]:
        """Query ActSignZsy2026 (中石油抽奖) activity state."""
        headers = build_zsy_headers(f"ActSignZsy2026,{self.token}")
        return self._request(
            "POST",
            "/ActSignIn2023/zsy/getActivityMain/JT/ActSignZsy2026",
            extra_headers=headers,
        )

    def claim_zsy_prize(self, prize_type: str = "zsy") -> dict[str, Any]:
        """Draw ActSignZsy2026 prize."""
        headers = build_zsy_headers(f"ActSignZsy2026,{self.token},{prize_type}")
        return self._request(
            "POST",
            "/ActSignIn2023/zsy/customPrize/JT/ActSignZsy2026",
            params={"type": prize_type},
            extra_headers=headers,
        )

    def query_tjlb_7day(self) -> dict[str, Any]:
        """Query 7-day special gift status."""
        return self._request("POST", "/ActSignIn2023/queryTjlb7DayInfo/JT/ActSignIn2023JT")

    def query_tjlb_info(self) -> dict[str, Any]:
        """Query full-month check-in and special gift status."""
        return self._request("GET", "/ActSignIn2023/queryTjlbInfo/JT/ActSignIn2023JT")

    def claim_custom_prize(self, prize_type: str, include_constid: bool = False) -> dict[str, Any]:
        """Claim `tjlb7` or `signFull` reward."""
        params: dict[str, Any] = {"type": prize_type}
        if include_constid:
            params["constid"] = self.constid
        return self._request("GET", "/ActSignIn2023/customPrize/JT/ActSignIn2023JT", params=params)

    def get_continuous_signin(self) -> dict[str, Any]:
        """Query continuous monthly check-in reward status."""
        return self._request(
            "POST",
            "/ActSignIn2023/ContinuousSignIn/getActivityMain/JT/ContinuousSignIn2026",
        )

    def claim_continuous_signin(self, month: int) -> dict[str, Any]:
        """Claim continuous monthly check-in reward for a given month."""
        return self._request(
            "POST",
            "/ActSignIn2023/ContinuousSignIn/customPrize/JT/ContinuousSignIn2026",
            params={"month": month},
        )

    def get_flip_status(self) -> dict[str, Any]:
        """Query sign-in flip-card status."""
        return self._request("POST", "/ActSignintoflip/queryStatus/JT/ActSignintoflipJT")

    def do_flip_prize(self) -> dict[str, Any]:
        """Draw flip-card prize."""
        return self._request("POST", "/ActSignintoflip/doPrize/JT/ActSignintoflipJT")


def run_account(
    client: CmccCheckinClient,
    dry_run: bool = False,
    claim_monthly: bool = False,
    claim_flip: bool = False,
) -> dict[str, Any]:
    """Run the full check-in and reward workflow for a single account."""
    summary: dict[str, Any] = {
        "ok": True,
        "token_expired": False,
        "account": "",
        "daily_signin": {"status": "unknown", "prizes": []},
        "zsy": {"status": "skipped", "prizes": []},
        "tjlb": {"status": "none", "prizes": []},
        "monthly": {"unclaimed_months": [], "claimed": []},
        "flip": {"count": 0, "prizes": []},
        "messages": [],
    }

    sign_info = client.get_sign_in()
    if str(sign_info.get("result")) == "-99999":
        msg = ERROR_CODES["-99999"]
        summary["ok"] = False
        summary["token_expired"] = True
        summary["daily_signin"]["status"] = "expired"
        summary["messages"].append(msg)
        return summary

    summary["account"] = sign_info.get("misdnmask") or "未知账号"
    if str(sign_info.get("result")) != "0":
        msg = f"查询签到状态失败: {explain_result(sign_info)}"
        summary["ok"] = False
        summary["daily_signin"]["status"] = "error"
        summary["messages"].append(msg)
        return summary

    # Step 2: Daily sign-in
    if sign_info.get("isSignIn"):
        existing = [
            f"{item.get('signInDate', '')}: {item.get('signInPrize', '')}".strip(": ")
            for item in (sign_info.get("signInList") or [])
        ]
        summary["daily_signin"] = {"status": "already_signed", "prizes": existing}
        summary["messages"].append(
            f"今日已签到 ({', '.join(existing) if existing else '已记录'})"
        )
    elif dry_run:
        summary["daily_signin"]["status"] = "dry_run_skip"
        summary["messages"].append("[dry-run] 未执行每日签到")
    else:
        sign_res = client.do_sign_in()
        res_code = str(sign_res.get("result", ""))
        if res_code == "0":
            prizes = _format_prizelist(sign_res.get("prizelist"))
            summary["daily_signin"] = {"status": "signed", "prizes": prizes}
            summary["messages"].append(
                f"每日签到成功，获得: {', '.join(prizes) if prizes else '无实物/流量奖励'}"
            )
        elif res_code == "-114":
            summary["daily_signin"]["status"] = "already_signed"
            summary["messages"].append(ERROR_CODES["-114"])
        else:
            summary["ok"] = False
            summary["daily_signin"]["status"] = "failed"
            hint = ""
            if not client.constid:
                hint = "（如提示风控拦截，请抓包补充 CMCC_CONSTID）"
            summary["messages"].append(f"每日签到失败: {explain_result(sign_res)}{hint}")

    # Step 3: ZSY (加油好礼 / ActSignZsy2026)
    try:
        zsy_main = client.get_zsy_main()
        if str(zsy_main.get("result")) == "0":
            remain = int(zsy_main.get("remainNum") or 0)
            if remain > 0:
                if dry_run:
                    summary["zsy"]["status"] = f"dry_run_available({remain})"
                    summary["messages"].append(f"[dry-run] 发现 {remain} 次加油好礼抽奖机会")
                else:
                    zsy_res = client.claim_zsy_prize("zsy")
                    if str(zsy_res.get("result")) == "0":
                        prizes = _format_prizelist(zsy_res.get("prizelist"))
                        summary["zsy"] = {"status": "claimed", "prizes": prizes}
                        summary["messages"].append(
                            f"加油好礼抽奖完成，获得: {', '.join(prizes) if prizes else '谢谢参与'}"
                        )
                    else:
                        summary["zsy"]["status"] = "failed"
                        summary["messages"].append(f"加油好礼抽奖失败: {explain_result(zsy_res)}")
            else:
                summary["zsy"]["status"] = f"no_chance(status={zsy_main.get('status')})"
        else:
            summary["zsy"]["status"] = f"error({zsy_main.get('result')})"
            summary["messages"].append(f"查询加油好礼失败: {explain_result(zsy_main)}")
    except Exception as exc:  # noqa: BLE001
        summary["zsy"]["status"] = "error"
        summary["messages"].append(f"加油好礼请求异常: {exc}")

    # Step 4: 7-day gift & full-month gift
    try:
        tjlb7 = client.query_tjlb_7day()
        claimable_7 = any(
            str(item.get("status")) == "1" for item in (tjlb7.get("lb7DayList") or [])
        )
        if claimable_7:
            if dry_run:
                summary["tjlb"]["status"] = "dry_run_tjlb7"
                summary["messages"].append("[dry-run] 发现可领取的 7 天特惠礼包")
            else:
                r7 = client.claim_custom_prize("tjlb7")
                prizes = _format_prizelist(r7.get("prizelist"))
                summary["tjlb"]["status"] = "claimed_tjlb7"
                summary["tjlb"]["prizes"].extend(prizes)
                summary["messages"].append(
                    f"7 天礼包领取完成: {', '.join(prizes) if prizes else explain_result(r7)}"
                )

        tjlb_info = client.query_tjlb_info()
        if str(tjlb_info.get("signFullStatus")) == "1":
            if dry_run:
                summary["messages"].append("[dry-run] 发现可领取的满月签奖励 (signFull)")
            else:
                rf = client.claim_custom_prize("signFull", include_constid=True)
                prizes = _format_prizelist(rf.get("prizelist"))
                summary["tjlb"]["status"] = "claimed_signFull"
                summary["tjlb"]["prizes"].extend(prizes)
                summary["messages"].append(
                    f"满月签奖励领取完成: {', '.join(prizes) if prizes else explain_result(rf)}"
                )
    except Exception as exc:  # noqa: BLE001
        summary["messages"].append(f"特惠礼包查询异常: {exc}")

    # Step 5: Continuous monthly check-in
    try:
        cont = client.get_continuous_signin()
        if str(cont.get("result")) == "0":
            unclaimed = [
                item
                for item in (cont.get("list") or [])
                if item.get("signStatus") == 1
                and item.get("signPrize")
                and item.get("prizeStatus") == 0
            ]
            summary["monthly"]["unclaimed_months"] = [
                {"month": m.get("month"), "prize": m.get("signPrize")} for m in unclaimed
            ]
            if unclaimed:
                desc = ", ".join(f"{m['month']}月({m['signPrize']})" for m in unclaimed)
                if claim_monthly and not dry_run:
                    for item in unclaimed:
                        month_val = int(item["month"])
                        m_res = client.claim_continuous_signin(month_val)
                        if str(m_res.get("result")) == "0":
                            prizes = _format_prizelist(m_res.get("prizelist"))
                            summary["monthly"]["claimed"].append(
                                {"month": month_val, "prizes": prizes}
                            )
                            summary["messages"].append(
                                f"连续月签 {month_val} 月领奖成功: {', '.join(prizes) if prizes else '已领取'}"
                            )
                        else:
                            summary["messages"].append(
                                f"连续月签 {month_val} 月领奖失败: {explain_result(m_res)}"
                            )
                else:
                    summary["messages"].append(f"发现未领取连续月签奖励: {desc}")
    except Exception as exc:  # noqa: BLE001
        summary["messages"].append(f"连续月签查询异常: {exc}")

    # Step 6: Flip card
    try:
        flip = client.get_flip_status()
        flip_count = int(flip.get("count") or 0)
        summary["flip"]["count"] = flip_count
        if flip_count > 0:
            if claim_flip and not dry_run:
                for _ in range(flip_count):
                    f_res = client.do_flip_prize()
                    if str(f_res.get("result")) == "0":
                        prizes = _format_prizelist(f_res.get("prizelist"))
                        summary["flip"]["prizes"].extend(prizes)
                        summary["messages"].append(
                            f"翻牌抽奖成功: {', '.join(prizes) if prizes else '谢谢参与'}"
                        )
                    else:
                        summary["messages"].append(f"翻牌抽奖失败: {explain_result(f_res)}")
                        break
            else:
                summary["messages"].append(f"当前有 {flip_count} 次签到翻牌机会")
    except Exception as exc:  # noqa: BLE001
        summary["messages"].append(f"翻牌状态查询异常: {exc}")

    return summary


def load_dotenv_if_present(env_path: Path | None = None) -> None:
    """Load simple KEY=VALUE lines from .env without overriding existing env vars."""
    target = env_path or (Path(__file__).resolve().parent / ".env")
    if not target.is_file():
        return
    for raw_line in target.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


def split_tokens(raw: str) -> list[str]:
    """Split multi-account tokens separated by '@', '&' or newlines."""
    tokens: list[str] = []
    for part in raw.replace("\r", "\n").replace("\n", "&").replace("@", "&").split("&"):
        t = part.strip()
        if t and t != "your-user-token-uuid-here":
            tokens.append(t)
    return tokens


def main(argv: list[str] | None = None) -> int:
    load_dotenv_if_present()

    parser = argparse.ArgumentParser(
        description="中国移动（北京移动 H5）每日签到与活动领奖自动化脚本",
    )
    parser.add_argument("--token", help="H5 userToken（支持 & 分隔多个账号，默认读取 CMCC_TOKEN）")
    parser.add_argument("--sso-token", help="一次性 SSO token（YZsidssolg...），自动换取 userToken")
    parser.add_argument("--constid", help="风控指纹 constid（默认读取 CMCC_CONSTID）")
    parser.add_argument("--dry-run", action="store_true", help="仅查询状态，不触发签到或抽奖")
    parser.add_argument(
        "--claim-monthly",
        action="store_true",
        default=os.environ.get("CMCC_CLAIM_MONTHLY", "0") == "1",
        help="自动领取连续月签奖励",
    )
    parser.add_argument(
        "--claim-flip",
        action="store_true",
        default=os.environ.get("CMCC_CLAIM_FLIP", "0") == "1",
        help="有翻牌次数时自动翻牌",
    )
    parser.add_argument("--json", action="store_true", help="以 JSON 格式输出结果")
    parser.add_argument("-v", "--verbose", action="store_true", help="输出调试日志")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.WARNING,
        format="%(asctime)s [%(levelname)s] %(message)s",
    )

    tokens = split_tokens(args.token or os.environ.get("CMCC_TOKEN", ""))
    sso_raw = (args.sso_token or os.environ.get("CMCC_SSO_TOKEN", "")).strip()
    constids = split_tokens(args.constid or os.environ.get("CMCC_CONSTID", ""))

    if not tokens and sso_raw:
        for sso in split_tokens(sso_raw):
            try:
                exchanged = CmccCheckinClient.exchange_sso_token(sso)
                tokens.append(exchanged["token"])
                logger.info("SSO token exchanged for %s", exchanged.get("misdnmask", ""))
            except Exception as exc:  # noqa: BLE001
                print(f"[错误] SSO token 换取失败: {exc}", file=sys.stderr)
                return 1

    if not tokens:
        print(
            "[错误] 未配置 CMCC_TOKEN。请复制 .env.example 为 .env 并填入 token，或使用 --token / --sso-token 参数。",
            file=sys.stderr,
        )
        return 1

    results: list[dict[str, Any]] = []
    overall_ok = True
    for idx, tok in enumerate(tokens):
        cid = constids[idx] if idx < len(constids) else (constids[0] if len(constids) == 1 else "")
        client = CmccCheckinClient(token=tok, constid=cid)
        res = run_account(
            client,
            dry_run=args.dry_run,
            claim_monthly=args.claim_monthly,
            claim_flip=args.claim_flip,
        )
        results.append(res)
        if not res["ok"] or res["token_expired"]:
            overall_ok = False

    if args.json:
        print(json.dumps(results, ensure_ascii=False, indent=2))
    else:
        for idx, res in enumerate(results, start=1):
            label = res["account"] or f"账号#{idx}"
            print(f"=== [{idx}] {label} ===")
            for msg in res["messages"]:
                print(f"  - {msg}")

    return 0 if overall_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
