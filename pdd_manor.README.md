# 拼多多多多果园（微信小程序版）自研脚本

基于微信小程序「拼多多 → 多多果园」真实抓包 HAR 逆向实现，提供 **Quantumult X** 自动抓凭证 + 三时段定时执行，以及 **Python CLI** 命令行版本。

---

## 一、支持功能与 HAR 接口解析

| 功能 | 接口路径 | 说明 |
| :--- | :--- | :--- |
| **果园 SSR 初始化** | `GET /garden_index_lz_0.html` | 提取 `window.rawData.globalStore.playerInfo.user_manor_info`，实时获取最新 `tubetoken`、水滴余额、作物等级进度、水壶和任务状态 |
| **三餐定时领水** | `POST /proxy/api/api/manor/mission/complete` (`mission_type: 37265`) | 自动匹配每日三餐时段（`06:00-09:00`、`11:00-14:00`、`18:00-21:00`），定时任务设为 `30 7,12,19 * * *` 刚好覆盖全部三餐 |
| **滴水壶领水** | `POST /proxy/api/api/manor/common/water/gain` (`type: 200263`) | 检测到蓄水桶有水时自动领取 |
| **达标任务领水** | `POST /manor/mission/list` → `mission/complete` | 扫描 `finished_count > drawed_count` 的已达标任务并领取水滴奖励 |
| **好友偷水** | `POST /manor-query/friend/list/page` → `manor/steal/water` | 自动筛选 `steal_water_status.status === 2` 的可偷好友（单次最多 5 位） |
| **自动浇水** | `POST /proxy/api/api/manor/water/cost` | 按配置的单次水量（默认 `100g`）、次数（默认 `3` 次）与最低保留水滴（默认 `200g`）自动浇水并汇报作物进度 |

---

## 二、为什么抓包里的「百亿补贴积分 / 打卡」没有单独自动化？

从你这份 HAR 里我也排查了积分和百亿补贴页面：
1. **积分页面 (`brand-burberry/bybt_point/point_unreceived`)**：抓包里没有签到领积分按钮动作，接口返回的唯一未领项是 `"去确认收货+4积分"`，且该组接口强制校验请求体里的动态加密风控字段 `anti_content`。
2. **百亿补贴页 (`hermes/index`、`brand-hermes-special-api/widget/getall`)**：同样强依赖前端动态生成的 `anti_content`（~730 字节）。
3. **风控与维护边界**：脚本**不伪造或绕过**拼多多动态风控签名（`anti-token` / `anti_content`），仅复用你本人真实捕获的 `Cookie`、`anti-token` 与服务端轮换的 `tubetoken`。如果某次浇水或任务被服务端返回风控错误，脚本会原样在通知中提示 `error_code / error_msg`，此时在微信小程序重新打开一次多多果园即可自动刷新凭证。

---

## 三、快速开始（Quantumult X）

### 1. 添加重写订阅（抓凭证）

圈X → 风车 → **重写** → 订阅 `+`：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/pdd_manor.conf
```

> 若你之前加过临时抓包用的 `pdd_capture.conf`，建议换成 `pdd_manor.conf`（或只保留这一条，避免重复重写）。

### 2. 添加任务订阅

圈X → 风车 → **任务** → 订阅 `+`：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/tasks/pdd-tasks.json
```

默认每天 `07:30`、`12:30`、`19:30` 各执行一次（正好对应早中晚三餐领水窗口）。

### 3. 添加 BoxJs 订阅（可选，调参用）

BoxJs → 订阅 → 添加：

```
https://raw.githubusercontent.com/xiaotaiye88/qx-jd-scripts/master/boxjs/pdd.boxjs.json
```

在「拼多多果园(自研)」里可自由设置每次浇水次数、单次水量（100g/10g）、最低保留水滴、偷水开关、任务开关。

### 4. 激活凭证

开着圈X（Proxy + MITM 开启），打开 **微信 → 小程序 → 拼多多 → 多多果园**（可顺手浇一次水以捕获最新 `anti-token`），看到通知 **「拼多多果园凭证 - 已更新凭证」** 后，去圈X → 任务 手动运行 **「拼多多果园(自研)」** 即可测试。

---

## 四、电脑 / 青龙面板命令行版（可选）

```bash
pip install requests
python tools/pdd_manor_checkin.py --cookie "PDDAccessToken=xxx; pdd_user_id=xxx; ..." --anti-token "..."
# 只读查看当前果园水滴/作物进度，不浇水不领奖
python tools/pdd_manor_checkin.py --cookie "..." --dry-run
```
