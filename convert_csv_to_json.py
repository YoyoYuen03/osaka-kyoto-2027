#!/usr/bin/env python3
"""
Convert trip_database.csv into web_app/trip_data.json for the 2027 Osaka & Kyoto Web App.
Whenever you update trip_database.csv, re-run this script:
    python3 web_app/convert_csv_to_json.py
"""

import csv
import json
import os
import re
from urllib.parse import quote_plus

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
_SAME_DIR_CSV = os.path.join(SCRIPT_DIR, "trip_database.csv")
CSV_PATH = _SAME_DIR_CSV if os.path.exists(_SAME_DIR_CSV) else os.path.normpath(os.path.join(SCRIPT_DIR, "..", "trip_database.csv"))
JSON_OUT = os.path.join(SCRIPT_DIR, "trip_data.json")

# ---------------------------------------------------------------------------
# 1. Confirmed Trip Metadata, Flights, Hotels, and 9-Day Route Skeleton
# ---------------------------------------------------------------------------
TRIP_META = {
    "title": "大阪・京都 9天自由行",
    "subtitle": "2027.01.16 – 01.24 · Kelly · Tiffany · Yoyo",
    "start_date": "2027-01-16",
    "end_date": "2027-01-24",
    "travelers": ["Kelly", "Tiffany", "Yoyo"],
    "default_hkd_rate": 0.052,
    "flights": {
        "outbound": {
            "day": 1,
            "date": "2027-01-16 (六)",
            "route": "HKG → KIX",
            "time": "08:30 → 13:05",
            "note": "抵達關西機場後搭 JR 特急 HARUKA 直達京都站（約75分）",
        },
        "inbound": {
            "day": 9,
            "date": "2027-01-24 (日)",
            "route": "KIX → HKG",
            "time": "17:20 → 21:00",
            "note": "建議 13:30–14:00 抵達關西機場 T1 4F，先完成 2027 新制退稅海關核驗再託運行李！",
        },
    },
    "hotels": [
        {
            "id": "HOTEL-1",
            "days": [1],
            "nights_label": "Day 1（1/16 六，1晚）",
            "city": "京都",
            "name_zh": "京都梅小路皇家公園酒店",
            "name_jp": "ザ ロイヤルパークホテル 京都梅小路",
            "station": "JR 嵯峨野線「梅小路京都西站」步行約 1 分",
            "google_maps_url": "https://maps.app.goo.gl/FpTu1nP9fKHK7WCDA",
            "lat": 34.9885,
            "lng": 135.7433,
        },
        {
            "id": "HOTEL-2",
            "days": [2],
            "nights_label": "Day 2（1/17 日，1晚）",
            "city": "京都",
            "name_zh": "京都 梅小路 花傳抄（共立リゾート）",
            "name_jp": "京都 梅小路 花伝抄",
            "station": "JR 嵯峨野線「梅小路京都西站」步行約 1 分（緊鄰 Day 1 飯店，換宿超輕鬆）",
            "google_maps_url": "https://maps.app.goo.gl/FcSbHckR74pCuJ7E7",
            "lat": 34.9891,
            "lng": 135.7426,
        },
        {
            "id": "HOTEL-3",
            "days": [3, 4, 5, 6, 7, 8],
            "nights_label": "Day 3–8（1/18 一 – 1/23 六，6晚；1/24退房）",
            "city": "大阪",
            "name_zh": "住一 心齋橋 5 號店",
            "name_jp": "住一 心斎橋5号店",
            "station": "Osaka Metro 堺筋線／長堀鶴見綠地線「長堀橋站」周邊（步行可達心齋橋）",
            "google_maps_url": "https://maps.app.goo.gl/qjSpU39CPxJcn6Y38",
            "lat": 34.6736,
            "lng": 135.5078,
        },
    ],
}

DAYS_CONFIG = [
    {
        "day": 1,
        "date": "1/16 (六)",
        "city": "京都",
        "title": "抵達關西 → 京都站抹茶首輪＆購物",
        "hotel_id": "HOTEL-1",
        "transport_memo": "關西機場 KIX 搭 JR 特急「HARUKA」（約75分，可用 ICOCA＋網路特急券）直達京都站 → 轉 JR 嵯峨野線 1 站至「梅小路京都西站」（或搭計程車 5 分直達飯店）。",
        "ticket_tip": "建議手機綁定 Apple Wallet ICOCA／Suica，全程刷卡進出站最省時！",
        "alert": "記得出發前至少 5 天先在「JR京都伊勢丹線上商店」實名預購丸久小山園抹茶（B1 取貨）；晚餐已安排 11F「モリタ屋壽喜燒」（建議預約）。",
        "stops": [
            {"item_id": "KY-001", "time": "16:15", "duration": "30分", "transit": "JR 嵯峨野線回京都站直結伊勢丹 B1F", "note": "出示護照與預購 Email 取貨（不可退稅）；順逛隔壁上林春松"},
            {"item_id": "KY-002", "time": "16:50", "duration": "25分", "transit": "伊勢丹 B1F 隔壁櫃位步行 1 分", "note": "每人限購 5 罐（同品項最多 2 罐），可辦退稅"},
            {"item_id": "KY-003", "time": "17:20", "duration": "40分", "transit": "JR 京都站西口改札前（伊勢丹 3F・SUVACO）", "note": "先吃人氣生茶凍／買抹茶粉，保留胃口上 11F 吃壽喜燒！"},
            {"item_id": "KY-040", "time": "18:30", "duration": "90分", "transit": "JR 京都伊勢丹 11F 直達（電梯直上免出站！）", "note": "⭐12.12 指定必食！百年京都黑毛和牛壽喜燒，眺望京都塔夜景（建議提前預約）"},
            {"item_id": "KY-004", "time": "20:05", "duration": "15分", "transit": "京都站構內京小町／八條口近鐵名店街（順逛 KY-009 Yojiya）", "note": "外帶焙茶拿鐵＋焙茶長崎蛋糕"},
            {"item_id": "KY-008", "time": "20:25", "duration": "20分", "transit": "京都站中央口步行 3 分（京都塔 Sando 1F，開至 21:00）", "note": "飯後甜點！售票機買券吃 ¥250 京都塔造型濃抹茶冰棒"},
            {"item_id": "KY-011", "time": "21:00", "duration": "45分", "transit": "JR 京都站前全家超商內（步行 3 分）", "note": "買全家炸雞免費噴槍炙燒配 ¥500 威士忌，微醺回飯店！"},
        ],
    },
    {
        "day": 2,
        "date": "1/17 (日)",
        "city": "京都",
        "title": "清水寺・二寧坂・和牛火山・河原町・下鴨神社・花たぬき",
        "hotel_id": "HOTEL-2",
        "transport_memo": "早上先步行 2 分鐘將行李寄放至隔壁「京都 梅小路 花傳抄」→ 搭計程車（3人平攤超划算約 ¥1,800）直抵清水坂 → 沿路下坡逛二寧坂、祇園吃和牛火山、河原町 → 京阪往出町柳參拜下鴨神社 → 回河原町吃花たぬき大阪燒。",
        "ticket_tip": "【聰明避雷對調】原草案 Day 2 去宇治會撞上丸久小山園本社＆堀井七茗園週日公休，已改排明日週一去宇治！",
        "alert": "「和牛火山 おあがり 祇園店」建議提前上網預約 12:15 午餐；下鴨神社授與所 17:00 關門，請預留時間。",
        "stops": [
            {"item_id": "KY-010", "time": "07:30", "duration": "30分", "transit": "飯店旁步行 1 分（先拖行李寄放隔壁花傳抄）", "note": "梅小路公園晨間咖啡，07:00 即營業"},
            {"item_id": "KY-020", "time": "08:30", "duration": "70分", "transit": "搭計程車直達清水坂（3人省時避人潮）", "note": "趁團客到達前拍空景清水舞台與音羽瀑布"},
            {"item_id": "KY-021", "time": "09:45", "duration": "40分", "transit": "由清水寺下坡步行進入三年坂・二寧坂", "note": "古色古香木造町家街景散步拍照"},
            {"item_id": "KY-022", "time": "10:30", "duration": "30分", "transit": "產寧坂／二年坂步行 3 分（順逛旁 KY-023 伊藤久右衛門）", "note": "現刷冰抹茶拿鐵＋抹茶冰淇淋（推薦 1–3 分糖）"},
            {"item_id": "KY-024", "time": "11:05", "duration": "25分", "transit": "步行 4 分至清水道旁", "note": "必掃「HJ Hojicha」焙茶粉！"},
            {"item_id": "KY-025", "time": "11:35", "duration": "20分", "transit": "步行 5 分至八坂塔旁", "note": "必買黃豆粉＋抹茶綜合現做蕨餅"},
            {"item_id": "KY-041", "time": "12:15", "duration": "65分", "transit": "步行約 8 分進入祇園北側（順逛 KY-027 Yojiya 祇園本店）", "note": "⭐12.12 指定必食！和牛火山 おあがり 祇園店（建議官網預約午餐！）"},
            {"item_id": "KY-029", "time": "13:45", "duration": "40分", "transit": "地下鐵烏丸御池站直結新風館（順逛 KY-028 LE LABO）", "note": "2026/12 全新開幕全球首間 Matcha Kitsuné！"},
            {"item_id": "KY-037", "time": "14:35", "duration": "35分", "transit": "步行回河原町京都 BAL", "note": "Kelly & Tiffany 專程試聞 BYREDO 日本限定／新香"},
            {"item_id": "KY-038", "time": "15:30", "duration": "60分", "transit": "京阪「祇園四條站」搭至「出町柳站」步行 10 分", "note": "搶相生社良緣戒指御守「相の環守」＋河合神社鏡繪馬"},
            {"item_id": "KY-031", "time": "16:55", "duration": "45分", "transit": "返程至烏丸御池西洞院（週日開至 18:00；或逛高島屋）", "note": "補貨丸久小山園西洞院限定茶品（順買 KY-026 GION GOZU 四條店宵夜布丁）"},
            {"item_id": "KY-042", "time": "18:15", "duration": "80分", "transit": "步行至新京極河原町店（或回京都站前店，營業至 23:00）", "note": "⭐12.12 指定必食！花たぬき京都風大阪燒＆九條蔥鐵板燒，飯後回花傳抄泡溫泉！"},
        ],
    },
    {
        "day": 3,
        "date": "1/18 (一)",
        "city": "京都",
        "title": "宇治抹茶朝聖 → 空蟬亭熟成炸豬排 → 移師大阪心齋橋吃燒鳥",
        "hotel_id": "HOTEL-3",
        "transport_memo": "早上從花傳抄退房寄放大行李於「京都站大型置物櫃」→ 搭近鐵／JR 往宇治掃茶 → 16:30 回京都搭計程車赴「空蟬亭」吃 17:00 提早晚餐 → 回京都站取行李赴大阪入住「住一 心齋橋 5 號店」→ 步行吃深夜燒鳥「きびたき」！",
        "ticket_tip": "宇治小倉三大家（丸久小山園本社／山政小山園／堀井七茗園）週一上午全開！空蟬亭週二三公休、今天週一 17:00 正常開門！",
        "alert": "⚠️「空蟬亭」務必提前於 TableCheck 預約 17:00 場次（注意 24 小時內取消收 ¥5,000/人）；心齋橋「炭火焼鳥 きびたき」開至凌晨 1 點，也建議先於 TableCheck 訂 21:00 席次！",
        "stops": [
            {"item_id": "KY-017", "time": "09:00", "duration": "40分", "transit": "近鐵京都線「小倉站」步行 7 分", "note": "開門第一批進場搶本店限定「巨椋の苑」與青嵐／五十鈴"},
            {"item_id": "KY-018", "time": "09:45", "duration": "20分", "transit": "宇治小倉周邊順路（⚠️僅收現金）", "note": "買四方の薫、小倉山與濃厚焙じ茶ラテ袋裝粉"},
            {"item_id": "KY-019", "time": "10:15", "duration": "30分", "transit": "搭車或計程車 8 分至宇治妙樂（10:00 開門）", "note": "宇治七茗園老舖，限購 5 瓶、早到防售罄"},
            {"item_id": "KY-012", "time": "11:00", "duration": "70分", "transit": "步行約 10 分至平等院正門", "note": "世界遺產十圓硬幣建築，先抽鳳凰堂內部拝観場次"},
            {"item_id": "KY-013", "time": "12:20", "duration": "70分", "transit": "JR 宇治站前（建議先抽整理券，順逛 KY-015 HOHO 本店）", "note": "吃本店限定竹筒生茶凍＆抹茶蕎麥麵，賣場可退稅無限購"},
            {"item_id": "KY-014", "time": "13:45", "duration": "45分", "transit": "步行約 10 分往京阪宇治站方向（順看 KY-016 星巴克表參道）", "note": "1 月限定「草莓抹茶提拉米蘇」＆冬季草莓抹茶大福"},
            {"item_id": "KY-043", "time": "17:00", "duration": "75分", "transit": "由宇治搭 JR 回京都站後轉計程車約 10 分（週一營業！）", "note": "⭐12.12 指定必食！京都超難訂「空蟬亭」冬眠熟成炸豬排（⚠️必預約 TableCheck）"},
            {"item_id": "OS-058", "time": "21:00", "duration": "90分", "transit": "回京都站取行李赴大阪入住「住一 心齋橋 5 號店」後步行 5 分", "note": "⭐12.12 指定必食！炭火焼鳥 きびたき（開至凌晨 1 點，TableCheck 建議預約！）"},
        ],
    },
    {
        "day": 4,
        "date": "1/19 (二)",
        "city": "大阪",
        "title": "梅田 Day 1｜百貨旗艦・動漫角色專區・露天神社・燒肉 Ushigoro",
        "hotel_id": "HOTEL-3",
        "transport_memo": "從心齋橋站搭 Osaka Metro **御堂筋線**直達「梅田站」（約 7 分鐘），全天以梅田車站連通商場步行逛街，零折返超舒適！",
        "ticket_tip": "梅田分兩天逛超輕鬆！今天先專攻「阪急梅田 ÉCHIRÉ、LUCUA SOUTH 10–13F 角色動漫專區、Alpen OSAKA」；中崎町文青區留到 Day 6（避開 OSA COFFEE 週二公休！）。",
        "alert": "ÉCHIRÉ 阪急梅田人氣品項建議 10:00 開門先買；晚上指定必食「燒肉 うしごろ 梅田店」務必提前 1 個月預約。",
        "stops": [
            {"item_id": "OS-042", "time": "10:00", "duration": "45分", "transit": "御堂筋線「梅田站」直結阪急梅田本店 B2F（順吃 OS-039 おこっぺ牛奶）", "note": "趁 10:00 開門第一波搶購艾許奶油費南雪／限量甜點，順逛 OS-033 阪急・阪神百貨"},
            {"item_id": "OS-035", "time": "12:00", "duration": "55分", "transit": "JR 大阪站直結 EkiMarché（輕鬆免排久，與昨日空蟬亭錯開炸豬排！）", "note": "利久炭烤厚切牛舌定食或改吃 LUCUA 美食街輕食"},
            {"item_id": "OS-030", "time": "13:15", "duration": "135分", "transit": "大阪站直結 LUCUA / LUCUA 1100 / LUCUA SOUTH", "note": "2026/11 全新開幕 10–13F 角色動漫專區：吉伊卡哇、三麗鷗、Nintendo、Pokémon 慢慢逛爆！"},
            {"item_id": "OS-038", "time": "15:45", "duration": "45分", "transit": "LUCUA 5F（現場候位）", "note": "必吃冬季限定草莓奶油千層可麗餅蛋糕"},
            {"item_id": "OS-032", "time": "16:45", "duration": "75分", "transit": "步行至茶屋町 6 層樓運動旗艦店（2026/8 新開幕）", "note": "超齊全潮鞋、跑步、戶外裝備一次補齊（支援退稅）"},
            {"item_id": "OS-029", "time": "18:20", "duration": "25分", "transit": "東梅田步行約 5 分（開至 24:00）", "note": "露天神社（お初天神）求戀愛良緣御守"},
            {"item_id": "OS-034", "time": "19:30", "duration": "90分", "transit": "梅田商圈內步行可達（⚠️務必提前預約）", "note": "⭐12.12 指定必食！頂級 A5 和牛燒肉 Ushigoro 梅田店，為梅田第一天完美收尾！"},
        ],
    },
    {
        "day": 5,
        "date": "1/20 (三)",
        "city": "大阪",
        "title": "日本環球影城 USJ 全日狂歡 → 蟹かに城慶功大餐",
        "hotel_id": "HOTEL-3",
        "transport_memo": "長堀橋／心齋橋搭地鐵至「西九條站」轉乘 JR 櫻島線至「環球城站 (Universal City)」（全程約 35 分鐘）。",
        "ticket_tip": "提前下載 USJ 官方 App 並綁定 3 人門票 QR 碼，入園瞬間立刻搶「超級任天堂世界」與「奇諾比奧咖啡店」整理券！",
        "alert": "今天週三排 USJ 剛剛好！既避開週末人潮，也完美閃過市區 1/20（第 3 週三）公休的寅ノすみか與カヌレ堂；晚餐「蟹かに城」必預約！",
        "stops": [
            {"item_id": "OS-053", "time": "08:00", "duration": "全日", "transit": "JR 夢咲線「環球城站」步行 5 分（建議提早 45 分排隊入園）", "note": "超級任天堂世界、咚奇剛國度、哈利波特、小小兵狂玩一整天"},
            {"item_id": "OS-054", "time": "11:30", "duration": "60分", "transit": "超級任天堂世界園區內（須當日搶 QR 碼整理券）", "note": "必點瑪利歐漢堡、問號磚塊提拉米蘇與蘑菇湯"},
            {"item_id": "OS-013", "time": "20:00", "duration": "90分", "transit": "搭 JR＋地鐵返回難波／心齋橋（步行回飯店超近）", "note": "⭐12.12 指定必食！蟹かに城 Kanikanijo（⚠️必預約，玩完 USJ 大啖松葉蟹！）"},
        ],
    },
    {
        "day": 6,
        "date": "1/21 (四)",
        "city": "大阪",
        "title": "勝尾寺達摩祈福 → 梅田 Day 2（KITTE・中崎町）→ 牛舌吉次",
        "hotel_id": "HOTEL-3",
        "transport_memo": "心齋橋站搭 Osaka Metro **御堂筋線**一路向北直達終點「箕面萱野站」（免換車！）→ 轉搭阪急巴士 20 分直達勝尾寺；回程原線直抵梅田逛 KITTE 與中崎町，晚上搭御堂筋線直回長堀橋吃「牛舌吉次」（距民宿步行 5 分）！",
        "ticket_tip": "⚠️ 勝尾寺巴士自 2026/10 起全面無現金（不收紙鈔硬幣），務必準備 ICOCA／信用卡感應或事先買好往返電子票！",
        "alert": "今天週四 OSA COFFEE 與中崎町小店正常營業（避開週二休）；晚餐「牛舌炭火燒 吉次 鰻谷店」建議提前預約 19:30！",
        "stops": [
            {"item_id": "OS-055", "time": "09:00", "duration": "120分", "transit": "御堂筋線「箕面萱野站」轉乘阪急巴士（無現金）", "note": "滿山滿谷紅色達摩必拍！集滿 6 個疊印章完成專屬明信片"},
            {"item_id": "OS-031", "time": "12:30", "duration": "90分", "transit": "御堂筋線返回 JR 大阪站西口直結（可在 KITTE 內順便吃午餐）", "note": "逛日本各地物產館與人氣伴手禮（可順看 OS-040 Konditorai／OS-041 DEL'IMMO）"},
            {"item_id": "OS-044", "time": "14:30", "duration": "55分", "transit": "步行約 10 分進入中崎町復古巷弄", "note": "人氣梨子 Logo 質感咖啡廳，必吃酥脆千層可麗餅＆炸豬排三明治"},
            {"item_id": "OS-045", "time": "15:40", "duration": "50分", "transit": "中崎町巷弄步行約 3 分（週四營業！）", "note": "機場登機證主題咖啡館，必點經典布丁與咖啡"},
            {"item_id": "OS-047", "time": "17:00", "duration": "60分", "transit": "搭 JR 大阪環狀線 1 站至福島站（16:00 開門趁早當輕食暖胃，亦可彈性跳過）", "note": "大阪最強排隊關東煮（點幾樣招牌起司捲心菜、蔥袋嘗鮮即可，留肚吃牛舌！）"},
            {"item_id": "OS-011", "time": "19:30", "duration": "90分", "transit": "御堂筋線直回心齋橋／長堀橋鰻谷（離住一步行 5 分！）", "note": "⭐12.12 指定必食！牛舌炭火燒 吉次 鰻谷店，厚切仙台炭火牛舌（建議提前預約）"},
        ],
    },
    {
        "day": 7,
        "date": "1/22 (五)",
        "city": "大阪",
        "title": "一日心齋橋｜寅ノすみか天婦羅・PARCO・大丸・硬幣戒指・大牧場涮涮鍋",
        "hotel_id": "HOTEL-3",
        "transport_memo": "全天從「住一 心齋橋 5 號店」出發**純步行**橫掃長堀橋・心齋橋・大丸・高津，戰利品買完隨時提回民宿放，完全免搭車奔波！",
        "ticket_tip": "週五是心齋橋最完美的一天：MooKEN（休一二）、カヌレ堂（休三）、寅ノすみか（休二＆第3週三）、OBRA（休四）今天「全部正常營業」！",
        "alert": "MooKEN 僅營業 11:00–14:00 售完即止；午餐「寅ノすみか」現場排隊建議 12:00 前到；晚餐「大牧場 高津店」建議預約！",
        "stops": [
            {"item_id": "OS-024", "time": "11:00", "duration": "30分", "transit": "從住一步行至心齋橋（營業僅 11:00–14:00！）", "note": "開門第一站搶購現擠酥脆迷你卡士達泡芙！"},
            {"item_id": "OS-026", "time": "11:35", "duration": "20分", "transit": "步行至長堀橋站旁（順手先把甜點提回民宿！）", "note": "日式迷你可麗露（抹茶紅豆、焙茶、黑糖核桃），週五營業！"},
            {"item_id": "OS-018", "time": "12:15", "duration": "60分", "transit": "步行至心齋橋／難波區", "note": "⭐12.12 指定必食！天婦羅定食專門 寅ノすみか（週五正常營業，避開 1/19–20 連休！）"},
            {"item_id": "OS-002", "time": "13:30", "duration": "100分", "transit": "心齋橋站直結 PARCO（含 3F OS-005 HARBS 下午茶）", "note": "吉伊卡哇／吉卜力／CAPCOM／潮流選物＋必吃 HARBS 水果千層"},
            {"item_id": "OS-003", "time": "15:20", "duration": "40分", "transit": "PARCO 連通隔壁大丸心齋橋店 B2F", "note": "掃貨茅乃舍經典原味＆蔬菜高湯粉（滿額可辦退稅！）"},
            {"item_id": "OS-004", "time": "16:15", "duration": "50分", "transit": "心齋橋步行約 5 分", "note": "挑選各國古硬幣現場打造 Kelly・Tiffany・Yoyo 三人專屬紀念戒指！"},
            {"item_id": "OS-021", "time": "17:15", "duration": "45分", "transit": "心齋橋周邊步行（順逛 JP-015 JINS 試戴腮紅眼鏡！）", "note": "週五正常營業（避開週四休）！品嚐濃厚宇治抹茶拿鐵＆甜點"},
            {"item_id": "OS-014", "time": "19:30", "duration": "90分", "transit": "日本橋／高津區步行或搭堺筋線 1 站即達（建議提前預約）", "note": "⭐12.12 指定必食！壽喜燒・涮涮鍋 大牧場 高津店（黑毛和牛 Shabu-shabu！）"},
        ],
    },
    {
        "day": 8,
        "date": "1/23 (六)",
        "city": "大阪",
        "title": "木津市場早市 → 小麦と生きる道拉麵 → 阿倍野＆雜貨 → New Babe 炸豬排",
        "hotel_id": "HOTEL-3",
        "transport_memo": "全程搭 **Osaka Metro 御堂筋線**：大國町站（木津市場）↔ 長堀橋（小麦と生きる道）↔ 天王寺（阿倍野）↔ 難波（New Babe 難波店），最後一天把想買的藥妝雜貨一次湊滿退稅！",
        "ticket_tip": "木津市場週六確定開市（原則僅收現金、11:00 前收攤）；今晚打包行李時請將所有「2027 新制退稅」商品集中放置、切勿拆食！",
        "alert": "核對 Visit Japan Web 退稅紀錄與各退稅平台綁卡狀態，確認明天 Day 9 機場核驗萬無一失；晚餐「New Babe 難波店」建議預約。",
        "stops": [
            {"item_id": "OS-001", "time": "08:30", "duration": "90分", "transit": "御堂筋線「大國町站」1 號出口步行 3 分", "note": "週六確定開市！現金大啖平價白草莓、哈密瓜與現切生魚片早餐"},
            {"item_id": "OS-057", "time": "11:30", "duration": "55分", "transit": "長堀橋站 2-B 出口步行 4 分（離住一民宿超近！）", "note": "⭐12.12 指定必食！小麦と生きる道（Google 4.7 高分雞白湯拉麵＆肉拌麵，避開週二休！）"},
            {"item_id": "OS-051", "time": "13:15", "duration": "85分", "transit": "御堂筋線「天王寺站」直結阿倍野 Q's MALL", "note": "超大間伊藤洋華堂超市補買日本零食、茶包、日用品（好買又便宜）"},
            {"item_id": "JP-008", "time": "15:00", "duration": "90分", "transit": "返回難波／心齋橋 HANDS、DAISO、3COINS、MUJI、藥妝最終補貨", "note": "一次買齊足弓鞋墊、富士山抹茶搖搖杯、夾式直髮梳、旅行壓縮神器、花王定型噴霧"},
            {"item_id": "OS-025", "time": "16:45", "duration": "50分", "transit": "Cross Hotel Osaka 1F（心齋橋步行 5 分）", "note": "冬季必吃超澎湃草莓鮮奶油鬆餅／蛋糕（建議預約）"},
            {"item_id": "OS-020", "time": "18:30", "duration": "75分", "transit": "難波中 1-14-12（南海難波站步行 3 分，難波店無休！）", "note": "⭐12.12 指定必食！New Babe 難波店低溫厚切炸豬排（與 Day 3 空蟬亭完美間隔 5 天！）"},
        ],
    },
    {
        "day": 9,
        "date": "1/24 (日)",
        "city": "大阪",
        "title": "悠閒退房・最後咖啡伴手禮 → 關西機場退稅＆返港",
        "hotel_id": "HOTEL-3",
        "transport_memo": "退房後至南海「難波站」寄放行李 → 12:30 搭乘南海電鐵特急 **Rapi:t**（對號座約 38 分鐘直達關西機場站），確保 **13:30–14:00 前** 抵達機場辦理退稅核驗！",
        "ticket_tip": "⚠️ 2027 退稅黃金口訣：**先過海關退稅核驗（T1 4F 保安檢查前）取得 GREEN → 再去航空公司櫃台託運行李！** 切勿先託運！",
        "alert": "17:20 KIX 起飛（21:00 抵 HKG）。出境審查後的 KIX Duty-Free 仍為「直接免稅價」，買零食美妝免跑退稅流程！",
        "stops": [
            {"item_id": "OS-027", "time": "10:00", "duration": "60分", "transit": "南船場步行可達（住一退房後順路早茶）", "note": "極具質感的手作器皿日本茶咖啡館，為關西之旅畫下溫柔句點"},
            {"item_id": "KY-034", "time": "11:15", "duration": "60分", "transit": "南海難波站旁「大阪高島屋」B1F（同時採買最後伴手禮）", "note": "補買一保堂茶舗宇治茶與高島屋限定伴手禮，12:30 準時搭 Rapi:t 往機場！"},
        ],
    },
]

# ---------------------------------------------------------------------------
# 2. 2027 Japan Tax-Free New Refund System Official Guide (Verified Dec 2026)
# ---------------------------------------------------------------------------
TAX_FREE_GUIDE_2027 = {
    "effective_date": "2026 年 11 月 1 日起全面實施（2027 年 1 月完全適用）",
    "headline": "全面改為「先付含稅價，出境海關核驗後退稅」（リファンド方式）",
    "key_changes": [
        {"label": "消費門檻", "detail": "同一店家同日消費滿「未稅 ¥5,000」（10% 含稅 ¥5,500／8% 含稅 ¥5,400）即可辦理退稅。"},
        {"label": "好消息：取消三大舊限制", "detail": "① 不再區分「一般品」與「消耗品」，全部合併計算；② 取消防拆透明密封袋包裝；③ 取消消耗品每日 ¥500,000 上限！"},
        {"label": "先付後退機制", "detail": "店內結帳一律先付含稅全額，出境日在關西機場過海關確認「有帶出境」後，再由店家配合的退稅公司退回信用卡或發放日圓現金（須於購買後 90 天內出境）。"},
        {"label": "禁拆禁食鐵則", "detail": "雖無密封袋，但食品、零食、化妝品、藥品在出境前仍不可食用或拆封消耗！同一張收據只要缺 1 件或吃掉 1 件，整張收據都無法退稅（服飾／電器原則可先帶出境，但仍須備妥供海關核驗）。"},
        {"label": "反詐騙提醒", "detail": "日本政府與國稅廳**不收退稅手續費**，也**絕對不會**用簡訊或 Email 寄送退稅連結！請只掃店家現場給的 QR Code 或官方 App。"},
    ],
    "platforms": [
        {
            "id": "vjw",
            "name": "Visit Japan Web（VJW 官方）",
            "type_badge": "官方必備・免下載App（網頁）",
            "cash_support": "不負責發款（對帳＋海關核驗專用）",
            "stores": "全日本所有免稅店通用（直連日本國稅廳與海關）",
            "fee": "免費（¥0）",
            "speed": "即時查詢紀錄／機場免排機台秒過關",
            "need_app": "免裝 App（手機瀏覽器加入主畫面即可）",
            "steps": [
                "出發前先註冊 VJW 並填好入境＆海關申報資料。",
                "抵達關西機場過完移民官拿到「上陸許可貼紙」後，立刻登入 VJW → 點選「免稅購買．退稅手續」→ 完成 ① 拍護照人臉頁 ＋ ② 掃描護照內的上陸許可 QR Code。",
                "在店內結帳可出示 VJW 免稅 QR Code＋實體護照，買完立刻能在 VJW 查到店家有無成功申報給日本政府（防漏登錄神器！）。",
                "回程 Day 9 在 KIX T1 4F 保安檢查前，連上海關專用 Wi-Fi 開啟 VJW 按「Confirm」，免排海關機台直接取得綠燈！"
            ],
            "pitfall": "⚠️ VJW 只負責「查紀錄」與「海關核驗」，不負責發退稅款！要退回信用卡仍須到各店對應的退稅平台（如下方 4 大平台）綁卡。"
        },
        {
            "id": "globalblue",
            "name": "Global Blue（環球藍聯）",
            "type_badge": "百貨必備・可裝 Shop Tax Free App",
            "cash_support": "可機場領現（KIX Cash Japan）／部分市區點",
            "stores": "大丸心齋橋、阪急梅田、京都／大阪高島屋、JR 京都伊勢丹、SUGI 藥局、Yodobashi",
            "fee": "依百貨／店家而定（高島屋約未稅 1.55%、Yodobashi 約 2.3%；伊勢丹／大丸另扣系統費）",
            "speed": "最快！過海關後約 3–5 個工作天（實測常當日～數日入帳）",
            "need_app": "建議先裝「Shop Tax Free」App（網頁亦可操作，免 CVV、免簡訊驗證）",
            "steps": [
                "出發前先下載 Global Blue 官方「Shop Tax Free」App 並預先登錄護照與收款信用卡（限護照本人同名卡）。",
                "在百貨免稅櫃台（大丸、阪急、高島屋、伊勢丹等）結帳時出示 App 條碼或護照，即可自動歸戶並追蹤每筆退款進度。",
                "若想在關西機場領日圓現金，辦理免稅時務必先主動告知百貨櫃台人員選領現金（免綁卡）。",
                "Day 9 過完 KIX 海關綠燈後，選信用卡會自動入帳；選現金則於出境審查後至 T1 3F Cash Japan 櫃台領取。"
            ],
            "pitfall": "⚠️ 匯率大陷阱：Global Blue 退至香港 Visa／Mastercard 常被強制以極差 DCC 匯率換成港幣入帳！建議優先綁定「JCB 卡」或選擇原幣日圓退款；另切勿在市區提前領現金，萬一機場忘過海關會被從信用卡扣回稅金＋罰款。"
        },
        {
            "id": "jtaxrefund",
            "name": "J-TaxRefund（J&J Tax Free）",
            "type_badge": "藥妝電器主力・無 App（純網頁）",
            "cash_support": "可機場領現（KIX Cash Japan，免登錄網站）",
            "stores": "唐吉訶德 Donki、松本清、大國藥妝、Sundrug、鶴羽藥妝、UNIQLO、GU、無印良品 MUJI、Bic Camera",
            "fee": "多數連鎖店報導為 0 手續費（依店家公告；選機場領現可能扣櫃台費）",
            "speed": "過海關後約 3–14 個工作天（官方保守估數週～2 個月）",
            "need_app": "沒有官方 App！（勿下載山寨 App；掃收據 QR 進 j-taxrefund.com，支援繁中）",
            "steps": [
                "結帳時出示護照（或 VJW QR）並支付含稅全額，收好印有退稅 QR Code 的收據。",
                "若選擇退回信用卡：可帶回飯店再掃 QR Code 進入 j-taxrefund.com → 拍護照驗證 → 綁定本人同名信用卡。",
                "同一護照號碼自動歸戶！在唐吉訶德、藥妝、MUJI 等不同分店買的 J-TaxRefund 單據只需綁卡一次。",
                "若想在 KIX 機場直接領日圓現金，完全不用上網登錄綁卡，過完海關綠燈直接去 T1 3F Cash Japan 領現即可。"
            ],
            "pitfall": "⚠️ 兩大地雷：① 綁卡時需填 CVV 並收「0 元日圓試刷簡訊 OTP」，出發前務必確認香港電話卡能在日本免費收漫遊 SMS！② 綁 Visa 卡小額退稅每筆可能被扣約 US$0.70 跨國費，建議改綁 Mastercard／JCB 卡或改機場領現。"
        },
        {
            "id": "pievat",
            "name": "PIE VAT",
            "type_badge": "Outlet 必裝・強制下載 App",
            "cash_support": "❌ 完全不可領現金（僅退卡／轉帳／電子錢包）",
            "stores": "三井 OUTLET PARK、LaLaport、Montbell、SHIBUYA109 及部分流行服飾商場",
            "fee": "未稅價 1.5%–3.0% 系統費 ＋ 提領匯出費約 0.28%–0.45%",
            "speed": "較慢，過海關後手動提領約 15–30 個工作天入帳",
            "need_app": "⚠️ 強制下載「PIE VAT」App！且不可回飯店補登",
            "steps": [
                "若行程中有逛 Montbell 或任何使用 PIE VAT 的商場，務必事先下載並註冊好「PIE VAT」App，免得在退稅櫃台現場排隊卡關。",
                "購物當天在店內或商場免稅櫃台打開 PIE VAT App，現場由店員協助掃描護照、入境上陸許可貼紙與收據完成登記。",
                "同帳號自動歸戶，所有 PIE VAT 合作店家的單據都會顯示於 App 內。",
                "Day 9 過完 KIX 海關確認並離境後，**務必手動打開 PIE VAT App 點選「提領 (Withdraw)」**至信用卡（免簡訊試刷）／銀行／PayPal，否則錢不會自動匯出！"
            ],
            "pitfall": "⚠️ 三大注意：① 必須購物當下在店內讓店員操作 App，帶回飯店無法補登；② 不能在機場領現金；③ 過完海關後一定要自己進 App 按提領！"
        },
        {
            "id": "jprefund",
            "name": "JPrefund（SmartDetax）",
            "type_badge": "雜貨常見・無 App（純網頁）",
            "cash_support": "可機場領現（KIX Cash Japan，每趟上限 ¥100,000）",
            "stores": "3COINS（買旅行壓縮神器！）、阿卡將本舖、思夢樂、COSMOS 藥妝及多間中小型選物店",
            "fee": "依店家與匯款管道（如 3COINS 定額 ¥320；匯款手續費約退稅額 0.1–0.5%）",
            "speed": "過海關後約 5–14 個工作天（部分店家可能逾 1 個月）",
            "need_app": "沒有官方 App！掃收據 QR 或輸 20 位交易碼進 jprefund.com（可回飯店弄）",
            "steps": [
                "結帳付含稅價並收好附有 QR Code 與 20 位交易號碼的退稅收據。",
                "回飯店後掃碼進入 jprefund.com，依指示完成「拍攝護照 ＋ 真人臉部自拍辨識（eKYC）」。",
                "選擇退款管道：本人同名信用卡（須填 CVV＋收 0 元試刷 OTP 簡訊）、Alipay+、微信支付、銀行轉帳或機場領現。",
                "同一護照自動歸戶；Day 9 過完 KIX 海關綠燈即啟動退款。"
            ],
            "pitfall": "⚠️ 關鍵差別：就算打算去關西機場領現金，也「必須」先上 JPrefund 網站完成確認並選領現金（狀態轉為已確認），不能像 J-TaxRefund 那樣不登錄直接衝櫃台！"
        },
        {
            "id": "others_kix",
            "name": "其他平台（Ocean／WAmazing）＆ KIX 出境免稅店",
            "type_badge": "補充避雷 ＋ 機場偷吃步",
            "cash_support": "KIX 出境後 Duty-Free 直接免稅，免跑流程！",
            "stores": "Ocean（Animate／山田電機，用 LINE 或微信小程式）；KIX T1 管制區內各大免稅店",
            "fee": "WAmazing 手續費高達退稅額 20%（最低 ¥300）；KIX Duty-Free 0 手續費",
            "speed": "KIX Duty-Free 現場直接免稅結帳！",
            "need_app": "Ocean 用 LINE／微信小程式；KIX Duty-Free 官網可事前預購",
            "steps": [
                "遇到 Animate／山田電機使用 Ocean Tax Refund，照店員指引開啟 LINE 或微信小程式綁定收款即可。",
                "若小額購物遇到 WAmazing（抽 20% 最低 ¥300），可先衡量是否值得辦退稅。",
                "【最強偷吃步】化妝品、香水、菸酒及熱門伴手禮，直接留到 Day 9 過完出境審查後在「KIX DUTY FREE」買（或事前於 KIX DUTY FREE 官網預購當日提貨），享原始免稅價、0 手續費、完全免過海關核驗！"
            ],
            "pitfall": "⚠️ 關西機場現金退稅由 Cash Japan 統一處理（位於 T1 3F 出境審查後，06:45–22:00，自助機 24h），僅處理 Global Blue、J-TaxRefund、JPrefund，且現金退稅可能另扣手續費（請確認螢幕實拿金額再按確認）。"
        },
    ],
    "checklist": [
        {"id": "tf-1", "text": "出發前：註冊 Visit Japan Web（VJW），填妥入境＆海關申報"},
        {"id": "tf-2", "text": "出發前：下載「Shop Tax Free (Global Blue)」App（百貨必備）；有逛 Montbell／商場可順便裝「PIE VAT」App"},
        {"id": "tf-3", "text": "出發前：確認香港手機門號在日本可免費收 SMS（綁 J-TaxRefund / JPrefund 需收 0 元試刷 OTP）"},
        {"id": "tf-4", "text": "出發前：準備護照本人同名信用卡（優先帶一張 Mastercard 或 JCB 避開 Visa 小額費＆DCC 差匯）"},
        {"id": "tf-5", "text": "Day 1 入境後：於 VJW 拍護照人臉＋掃上陸許可貼紙 QR，開通免稅對帳與機場線上核驗"},
        {"id": "tf-6", "text": "Day 8 打包時：所有退稅品集中放好、切勿拆食；核對 VJW 購買紀錄與各退稅平台綁卡狀態"},
        {"id": "tf-7", "text": "Day 9 機場：13:30–14:00 抵 KIX T1 4F → 先連海關 Wi-Fi 過核驗拿 GREEN → 再託運行李！"},
        {"id": "tf-8", "text": "Day 9 過關後：有 PIE VAT 消費記得手動進 App 按「提領」；選現金退稅去 T1 3F Cash Japan 櫃台"},
    ],
    "kix_steps": [
        {"step": "1", "title": "13:30–14:00 抵達 KIX（起飛前 3–3.5 小時）", "desc": "針對 17:20 KIX→HKG 班機，請提早抵達！所有退稅商品必須保留在尚未託運的行李中，**絕對不可先辦行李託運**。"},
        {"step": "2", "title": "T1 4F（保安檢查前）完成海關核驗", "desc": "【方法 A 最快・手機 VJW】前往 T1 4F 指定區域，關閉漫遊/eSIM 改連海關專用 Wi-Fi（SSID：`Customs_WiFi_For_TaxRefund`／密碼：`jcustoms`），打開 VJW →「退稅手續」按 Confirm。\n【方法 B・自助機台】直接在 T1 4F「24 小時稅關專用端末（Kiosk）」掃描實體護照。"},
        {"step": "3", "title": "依螢幕燈號行動（GREEN vs RED）", "desc": "🟢 **GREEN（Completed）**：海關確認完成！立刻安心前往航空公司櫃台 Check-in 與託運行李。\n🔴 **RED（Not Completed）**：被抽中人工查驗！請帶著「全部退稅商品與收據」往旁邊海關檢查櫃台核對後再託運。"},
        {"step": "4", "title": "收款＆提領退稅款", "desc": "・**信用卡**：Global Blue 約 3–5 天、J-TaxRefund／JPrefund 約 3–14 天自動入帳；**PIE VAT 務必自行進 App 按提領**！\n・**日圓現金**：通過出境審查後，至 **T1 3F Cash Japan 現金還付櫃台**（06:45–22:00）或 24h 機台領取（支援 Global Blue、J-TaxRefund、JPrefund）。"},
    ],
}

# ---------------------------------------------------------------------------
# 3. Coordinates lookup (Accurate lat/lng for Leaflet.js map)
# ---------------------------------------------------------------------------
COORDS = {
    # Kyoto Station
    "KY-001": (34.9858, 135.7576),
    "KY-002": (34.9857, 135.7574),
    "KY-003": (34.9859, 135.7580),
    "KY-004": (34.9850, 135.7588),
    "KY-005": (34.9873, 135.7587),
    "KY-006": (34.9846, 135.7590),
    "KY-007": (34.9875, 135.7592),
    "KY-008": (34.9876, 135.7594),
    "KY-009": (34.9847, 135.7584),
    "KY-010": (34.9883, 135.7438),
    "KY-011": (34.9879, 135.7579),
    # Uji
    "KY-012": (34.8893, 135.8077),
    "KY-013": (34.8902, 135.8017),
    "KY-014": (34.8955, 135.8065),
    "KY-015": (34.8920, 135.8054),
    "KY-016": (34.8906, 135.8068),
    "KY-017": (34.8936, 135.7867),
    "KY-018": (34.8944, 135.7848),
    "KY-019": (34.8919, 135.8034),
    # Kiyomizu / Gion
    "KY-020": (34.9949, 135.7850),
    "KY-021": (34.9977, 135.7808),
    "KY-022": (34.9972, 135.7810),
    "KY-023": (34.9971, 135.7813),
    "KY-024": (34.9985, 135.7785),
    "KY-025": (34.9984, 135.7793),
    "KY-026": (35.0036, 135.7753),
    "KY-027": (35.0037, 135.7738),
    # Kawaramachi / Karasuma Oike
    "KY-028": (35.0096, 135.7599),
    "KY-029": (35.0097, 135.7601),
    "KY-030": (35.0095, 135.7600),
    "KY-031": (35.0085, 135.7556),
    "KY-032": (35.0035, 135.7685),
    "KY-033": (35.0036, 135.7688),
    "KY-034": (35.0034, 135.7684),
    "KY-035": (35.0088, 135.7675),
    "KY-036": (35.0044, 135.7686),
    "KY-037": (35.0058, 135.7690),
    # Shimogamo / Nishijin
    "KY-038": (35.0392, 135.7730),
    "KY-039": (35.0315, 135.7478),
    # 12.12 New Must-Eat Kyoto
    "KY-040": (34.9858, 135.7577),
    "KY-041": (35.0044, 135.7751),
    "KY-042": (35.0074, 135.7681),
    "KY-043": (35.0199, 135.7478),
    # Cross-city
    "OSKY-001": (35.0038, 135.7692),
    # Osaka Namba / Shinsaibashi
    "OS-001": (34.6562, 135.4979),
    "OS-002": (34.6736, 135.5008),
    "OS-003": (34.6732, 135.5010),
    "OS-004": (34.6725, 135.4998),
    "OS-005": (34.6737, 135.5009),
    "OS-006": (34.6710, 135.5042),
    "OS-007": (34.6719, 135.5046),
    "OS-008": (34.6681, 135.5028),
    "OS-009": (34.6695, 135.5036),
    "OS-010": (34.6664, 135.5049),
    "OS-011": (34.6745, 135.5048),
    "OS-012": (34.6668, 135.5035),
    "OS-013": (34.6688, 135.5016),
    "OS-014": (34.6656, 135.5092),
    "OS-015": (34.6752, 135.5023),
    "OS-016": (34.6739, 135.5031),
    "OS-017": (34.6660, 135.5024),
    "OS-018": (34.6675, 135.5042),
    "OS-019": (34.6723, 135.4986),
    "OS-020": (34.6632, 135.4999),
    "OS-021": (34.6748, 135.4976),
    "OS-022": (34.6730, 135.4980),
    "OS-023": (34.6728, 135.5017),
    "OS-024": (34.6742, 135.5025),
    "OS-025": (34.6700, 135.5006),
    "OS-026": (34.6753, 135.5067),
    "OS-027": (34.6769, 135.4998),
    "OS-028": (34.6820, 135.5003),
    # Osaka Umeda / Nakazakicho / Fukushima
    "OS-029": (34.7002, 135.5005),
    "OS-030": (34.7031, 135.4956),
    "OS-031": (34.7016, 135.4939),
    "OS-032": (34.7061, 135.4988),
    "OS-033": (34.7025, 135.4985),
    "OS-034": (34.6990, 135.4972),
    "OS-035": (34.7022, 135.4949),
    "OS-036": (34.7010, 135.5003),
    "OS-037": (34.7021, 135.5018),
    "OS-038": (34.7033, 135.4958),
    "OS-039": (34.7014, 135.4983),
    "OS-040": (34.7020, 135.4962),
    "OS-041": (34.6998, 135.4960),
    "OS-042": (34.7026, 135.4988),
    "OS-043": (34.7113, 135.4988),
    "OS-044": (34.7076, 135.5042),
    "OS-045": (34.7068, 135.5051),
    "OS-046": (34.7052, 135.5122),
    "OS-047": (34.6956, 135.4872),
    "OS-048": (34.6978, 135.4858),
    # Osaka Castle / Tanimachi
    "OS-049": (34.6873, 135.5262),
    "OS-050": (34.6812, 135.5169),
    # Tennoji / Nagai
    "OS-051": (34.6448, 135.5117),
    "OS-052": (34.6114, 135.5210),
    # USJ
    "OS-053": (34.6654, 135.4323),
    "OS-054": (34.6660, 135.4332),
    # Suburbs
    "OS-055": (34.8657, 135.4910),
    "OS-056": (34.7327, 135.5797),
    # 12.12 New Must-Eat Osaka
    "OS-057": (34.6775, 135.5052),
    "OS-058": (34.6716, 135.5032),
}

AREA_FALLBACK_COORDS = {
    "京都站周邊": (34.9858, 135.7588),
    "宇治": (34.8902, 135.8035),
    "清水寺・祇園": (34.9980, 135.7795),
    "河原町・烏丸御池": (35.0055, 135.7665),
    "下鴨・西陣": (35.0355, 135.7600),
    "難波・心齋橋": (34.6720, 135.5015),
    "梅田・中崎町・福島": (34.7024, 135.4960),
    "大阪城・谷町": (34.6860, 135.5230),
    "天王寺・阿倍野・長居": (34.6455, 135.5130),
    "USJ・灣區": (34.6654, 135.4323),
    "大阪郊區（箕面・門真）": (34.7900, 135.5300),
}

# Buyer assignments (explicitly matched from screenshots/wishlist; rest default to '共用' or 'Yoyo')
BUYER_MAP = {
    "JP-015": ["Tiffany"],
    "KY-037": ["Tiffany", "Kelly"],
    "KY-028": ["Yoyo", "Tiffany"],
    "JP-014": ["Tiffany", "Kelly"],
    "KY-001": ["Yoyo"],
    "KY-017": ["Yoyo"],
    "KY-018": ["Yoyo"],
    "KY-019": ["Yoyo"],
    "KY-024": ["Yoyo"],
    "OS-004": ["Yoyo", "Tiffany", "Kelly"],
    "OS-030": ["Yoyo", "Tiffany", "Kelly"],
    "OS-003": ["Yoyo"],
}

# Estimated / extracted reference prices (JPY) for shopping list convenience
REF_PRICE_MAP = {
    "KY-001": 2200,
    "KY-002": 1800,
    "KY-005": 1600,
    "KY-006": 1500,
    "KY-009": 1200,
    "KY-017": 2000,
    "KY-018": 1800,
    "KY-019": 2500,
    "KY-023": 1600,
    "KY-024": 1800,
    "KY-027": 1500,
    "KY-028": 14000,
    "KY-031": 2200,
    "KY-032": 2200,
    "KY-033": 2000,
    "KY-034": 1800,
    "KY-037": 26000,
    "OS-002": 5000,
    "OS-003": 2268,
    "OS-004": 4500,
    "OS-030": 6000,
    "OS-031": 3000,
    "OS-032": 12000,
    "OS-033": 8000,
    "OS-040": 1944,
    "OS-042": 3240,
    "OS-051": 3500,
    "OS-056": 15000,
    "JP-005": 160,
    "JP-006": 1200,
    "JP-007": 650,
    "JP-008": 2420,
    "JP-009": 1980,
    "JP-010": 220,
    "JP-011": 1650,
    "JP-012": 1320,
    "JP-013": 700,
    "JP-014": 11200,
    "JP-015": 9900,
}

# 12.12 User-confirmed locked-in must-eat restaurants (all scheduled Day 1–8)
MUST_EAT_LOCKED = {
    "KY-040",  # モリタ屋 JR京都伊勢丹店 (Day 1)
    "KY-041",  # 和牛火山 おあがり 祇園店 (Day 2)
    "KY-042",  # 花たぬき 河原町店／京都站前店 (Day 2)
    "KY-043",  # 空蟬亭 (Day 3)
    "OS-058",  # 炭火焼鳥 きびたき (Day 3)
    "OS-034",  # 燒肉 うしごろ 梅田店 (Day 4)
    "OS-013",  # 蟹かに城 (Day 5)
    "OS-011",  # 牛舌炭火燒 吉次 鰻谷店 (Day 6)
    "OS-018",  # 天婦羅定食專門 寅ノすみか (Day 7)
    "OS-014",  # 壽喜燒・涮涮鍋 大牧場 高津店 (Day 7)
    "OS-057",  # 小麦と生きる道 (Day 8)
    "OS-020",  # New Babe 難波店 (Day 8)
}

# Booking window reminders for reservation items
BOOKING_WINDOWS = {
    "KY-001": "取貨日「至少 5 天前」於 JR京都伊勢丹線上商店實名下單付款（建議 2027/1/8 前完成）",
    "KY-040": "⭐ 指定必食！建議出發前 2–4 週預約窗邊座位（目標 Day 1 1/16 週六 18:30，モリタ屋 JR京都伊勢丹 11F）",
    "KY-041": "⭐ 指定必食！建議提前於 SelectType 預約 3 人席（目標 Day 2 1/17 週日 12:15 祇園午餐）",
    "KY-042": "⭐ 指定必食！週日晚間熱門，建議於官網／HotPepper 預約（目標 Day 2 1/17 週日 18:15 河原町店）",
    "KY-043": "⭐ 指定必食・必預約！僅接受 TableCheck 線上訂位，目標 Day 3 1/18 週一 17:00（公休二・三，週一營業；24 小時內取消扣 ¥5,000／人）",
    "OS-058": "⭐ 指定必食！人氣炭火燒鳥建議於 TableCheck 預訂（目標 Day 3 1/18 週一 21:00 心齋橋宵夜，營業至凌晨 01:00）",
    "OS-034": "⭐ 指定必食！頂級燒肉建議 1 個月前於官網／Tabelog 預訂（目標 Day 4 1/19 週二 19:30 梅田 Day 1）",
    "OS-013": "⭐ 指定必食！建議出發前 2–4 週線上預約（目標 Day 5 1/20 週三 20:00 USJ 後蟹料理晚餐）",
    "OS-011": "⭐ 指定必食！極厚烤牛舌名店建議提前透過 Tabelog／電話預約 3 人席（目標 Day 6 1/21 週四 19:30 鰻谷店）",
    "OS-018": "⭐ 指定必食！午間採現場排隊，目標 Day 7 1/22 週五 12:15（已避開週二及每月第 3 個週三公休）",
    "OS-014": "⭐ 指定必食！壽喜燒・涮涮鍋名店建議出發前 2–3 週預約（目標 Day 7 1/22 週五 19:30 高津店）",
    "OS-057": "⭐ 指定必食！排隊雞白湯拉麵，目標 Day 8 1/23 週六 11:30（週六正常營業，距住一 5 號店僅步 4 分）",
    "OS-020": "⭐ 指定必食！林SPF豬排人氣店建議提前預約（目標 Day 8 1/23 週六 18:30 難波店，年中無休）",
    "OS-006": "備案海鮮居酒屋，若替換行程建議出發前 3–4 週於 Tabelog 預約",
    "OS-010": "超熱門備案燒肉，若替換行程須於開放日（約 1 個月前）立即搶位",
    "OS-052": "（目前未排入行程，列為備案；若臨時想去須避開 1/18 休館並提前至官網購票）",
    "OS-053": "建議出發前 1–2 個月於 Klook／KKday／USJ 官網購買門票（目標 Day 5 1/20 週三）",
    "OS-054": "無提前預約！Day 5 USJ 入園當日進入超級任天堂世界立刻掃門口 QR 碼搶整理券",
    "OS-055": "出發前可預先於手機購買「箕面萱野站↔勝尾寺」往返電子巴士票（目標 Day 6 1/21 週四，現場不收現金）",
    "OS-007": "備案壽喜燒，若替換行程須提前預約並避開 1/19–20 公休日",
    "OS-008": "備案燒肉，若改選法善寺熟成和牛建議出發前 2–3 週透過 TableCheck／Tabelog 預約",
    "OS-043": "建議提前線上預約中津豐崎店午間席次（目標 Day 4 1/19 週二 12:15）",
    "OS-025": "草莓季熱門，建議預約（目標 Day 8 1/23 週六 15:30）",
}


def build_maps_url(row):
    raw = (row.get("google_maps_url") or "").strip()
    if raw:
        return raw.split(" | ")[0].strip()
    # Fallback clean Google Maps search query using Japanese name + city
    city_hint = ""
    if "京都" in row["city"] and "大阪" not in row["city"]:
        city_hint = " 京都"
    elif "大阪" in row["city"] and "京都" not in row["city"]:
        city_hint = " 大阪"
    query = f"{row['name_jp']}{city_hint}"
    return f"https://www.google.com/maps/search/?api=1&query={quote_plus(query)}"


def extract_price_jpy(item_id, highlights):
    if item_id in REF_PRICE_MAP:
        return REF_PRICE_MAP[item_id]
    m = re.search(r"¥\s*([0-9,]+)", highlights)
    if m:
        try:
            return int(m.group(1).replace(",", ""))
        except ValueError:
            pass
    return 0


def classify_booking(res_str):
    if res_str.startswith("是"):
        return "must"
    if res_str.startswith("建議"):
        return "recommended"
    if "排隊" in res_str or "整理券" in res_str or "預購" in res_str:
        return "queue"
    return "none"


def main():
    # Build schedule lookup from DAYS_CONFIG
    scheduled_lookup = {}
    for d in DAYS_CONFIG:
        for idx, stop in enumerate(d["stops"]):
            scheduled_lookup[stop["item_id"]] = {
                "day": d["day"],
                "date": d["date"],
                "time": stop["time"],
                "order": idx + 1,
            }

    items = []
    with open(CSV_PATH, encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            item_id = row["id"].strip()
            coords = COORDS.get(item_id)
            if not coords:
                coords = AREA_FALLBACK_COORDS.get(row["area"], None)

            sched = scheduled_lookup.get(item_id)
            booking_tier = classify_booking(row["reservation_required"])
            buyers = BUYER_MAP.get(item_id, ["共用"])
            ref_price = extract_price_jpy(item_id, row["highlights"])

            items.append({
                "id": item_id,
                "city": row["city"],
                "area": row["area"],
                "category": row["category"],
                "name_zh_en": row["name_zh_en"],
                "name_jp": row["name_jp"],
                "nearest_station": row["nearest_station"],
                "opening_hours": row["opening_hours"],
                "closed_days": row["closed_days"],
                "reservation_required": row["reservation_required"],
                "booking_tier": booking_tier,
                "booking_window": BOOKING_WINDOWS.get(item_id, ""),
                "must_eat_locked": item_id in MUST_EAT_LOCKED,
                "highlights": row["highlights"],
                "maps_url": build_maps_url(row),
                "sources": row["sources"],
                "needs_confirmation": row["needs_confirmation"] == "是",
                "lat": coords[0] if coords else None,
                "lng": coords[1] if coords else None,
                "scheduled_day": sched["day"] if sched else None,
                "scheduled_time": sched["time"] if sched else None,
                "in_backup_pool": sched is None,
                "buyers": buyers,
                "ref_price_jpy": ref_price,
            })

    # Verify all scheduled stop IDs exist in items
    item_ids = {it["id"] for it in items}
    for d in DAYS_CONFIG:
        for s in d["stops"]:
            assert s["item_id"] in item_ids, f"Missing item_id {s['item_id']} in Day {d['day']}"

    payload = {
        "generated_from": "trip_database.csv",
        "meta": TRIP_META,
        "days": DAYS_CONFIG,
        "tax_free_guide_2027": TAX_FREE_GUIDE_2027,
        "items": items,
    }

    with open(JSON_OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    scheduled_cnt = sum(1 for x in items if x["scheduled_day"] is not None)
    backup_cnt = sum(1 for x in items if x["in_backup_pool"])
    must_go_sched = sum(1 for x in items if x["category"] == "必去" and x["scheduled_day"] is not None)
    must_go_total = sum(1 for x in items if x["category"] == "必去")
    print(f"Generated {JSON_OUT}")
    print(f"Total items: {len(items)} | Scheduled in Day 1–9: {scheduled_cnt} | Backup pool: {backup_cnt}")
    print(f"必去 scheduled: {must_go_sched}/{must_go_total}")


if __name__ == "__main__":
    main()
