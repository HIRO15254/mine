# 外部アプリ用 API

スマホのショートカットアプリなどから、タイマーを操作したり、位置を送ったりするための小さな JSON API です。

## トークン

設定画面の「APIトークン」でトークンを発行します。トークンは発行したときに一度だけ表示されるので、その場でコピーします。なくしたら削除して発行し直します。

すべてのリクエストに次のヘッダーを付けます。

```
Authorization: Bearer mine_xxxxxxxx…
```

この API はトークンだけを受け付けます（ブラウザのログイン状態では使えません）。トークンで操作できるのは記録やタスクなどで、トークン自体の発行と削除はブラウザからしかできません。

## エンドポイント

ベース URL は `<API の URL>/v1` です。本番では `https://api.mine.hiro15254.com/v1` です。

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/timer` | 計測中の記録 |
| POST | `/timer/start` | 計測を始める（計測中のものは止める） |
| POST | `/timer/stop` | 計測を止める |
| GET | `/projects` | プロジェクトの一覧 |
| POST | `/location` | スマホの位置を 1 点送る |

### GET /timer

```json
{
  "running": true,
  "description": "論文を読む",
  "project": "大学 / 研究",
  "startedAt": "2026-11-06T01:00:00.000Z",
  "elapsed": "0:42",
  "elapsedMinutes": 42,
  "text": "0:42 論文を読む（大学 / 研究）"
}
```

計測していないときは `running` が `false` で、`text` は「計測していません」です。`text` はそのまま通知やウィジェットに出せる1行です。

### POST /timer/start

本文（JSON）かクエリで、次を指定できます。どれも省略できます。

- `description`: 説明
- `project`: プロジェクト名か「大学 / 研究」のようなパス（アーカイブしたものは除く）
- `projectId`: プロジェクトの ID（`/projects` で確認）
- `taskId`: タスクの ID。説明とプロジェクトはタスクから補われます

返り値は `GET /timer` と同じ形です。知らないプロジェクト名を指定すると 400 になります。

### POST /timer/stop

```json
{ "stopped": true, "durationMinutes": 65, "text": "停止しました 1:05 論文を読む" }
```

計測していなかったときは `{ "stopped": false, "text": "計測していません" }` です。

### POST /location

本文（JSON）で位置を 1 点送ります。

- `latitude`, `longitude`: 緯度・経度（必須）
- `accuracy`: 精度（メートル）
- `speedKmh`: 速さ（km/h）
- `battery`: 電池残量（0〜100）
- `recordedAt`: 測った時刻（エポックミリ秒）。省略すると受け取った時刻

数は `"35.68"` のような文字列でも受け付け、空の文字列は省略と同じに扱います（MacroDroid のマジックテキストがそのまま入れられるように）。

```json
{ "recorded": true, "recordedAt": 1797484084360 }
```

同じ時刻の点をもう一度送ると `recorded` が `false` になり、最初の 1 点が残ります。位置は 90 日たつと消えます。

## Android: MacroDroid で位置を送る

[MacroDroid](https://play.google.com/store/apps/details?id=com.arlosoft.macrodroid) のマクロで、数分おきに位置を送ります。

1. 設定の「APIトークン」で `MacroDroid` などの名前でトークンを発行します。
2. Claude からもらったマクロのリンクを開いて MacroDroid に読み込みます。
3. マクロの変数 `mine_token` に、発行したトークンを入れます（マクロの中にトークンは入っていません）。
4. MacroDroid に位置情報の権限（「常に許可」）を与えます。

マクロは5分おきに位置を取り直し、取れたときだけ `POST /v1/location` に次の本文を送ります。MacroDroid には位置を測った時刻のマジックテキストがないので `recordedAt` は送らず、受け取った時刻で記録します。

```json
{"latitude": "{last_loc_lat}", "longitude": "{last_loc_long}", "accuracy": "{last_loc_accuracy}", "speedKmh": "{last_loc_speed_kmh}", "battery": "{battery}"}
```

## Android: HTTP Shortcuts での設定例

[HTTP Shortcuts](https://play.google.com/store/apps/details?id=ch.rmy.android.http_shortcuts)（無料）を使うと、ホーム画面のアイコンやウィジェットから操作できます。

1. **トークンを変数にする**: 「変数」で `mine_token` という定数の変数を作り、発行したトークンを入れます。
2. **ショートカットを作る**: 「＋」→「通常のショートカット」で、次の3つを作ります。
   - 計測状態: `GET https://api.mine.hiro15254.com/v1/timer`
   - 停止: `POST https://api.mine.hiro15254.com/v1/timer/stop`
   - 開始（よく使う作業ごとに）: `POST https://api.mine.hiro15254.com/v1/timer/start`、本文は JSON で `{"description": "論文を読む", "project": "大学 / 研究"}`
3. **ヘッダー**: どのショートカットにも `Authorization` ヘッダーを足し、値を `Bearer {mine_token}` にします（`{}` ボタンから変数を差し込みます）。
4. **結果の表示**: 「スクリプト」の「成功したときに実行」に次を入れると、返ってきた1行だけがトーストで出ます。
   ```js
   showToast(JSON.parse(response.body).text);
   ```
   「レスポンスの処理」は「表示しない」にします。
5. **ホーム画面に置く**: ショートカットを長押しして「ホーム画面に配置」、またはホーム画面のウィジェットから HTTP Shortcuts のウィジェットを置きます。

アプリの画面の項目名はバージョンによって少し違うことがあります。

## ホーム画面ウィジェット（見るだけ）

今日の予定（終わったものを除く）、今日のタスク、タイマーの状態を 1 枚にまとめたページがあります。ウェブページをウィジェットとして表示する Android アプリ（Play ストアで「HTML Widget」「Web Widget」などと探すと見つかります）に URL を設定して使います。ウィジェットからは操作できず、表示はアプリが決めた間隔（数分〜数十分おき）で更新されます。

1. Mine の **設定 → ウィジェット** で「URL を発行」を押し、表示された URL をコピーします。URL は発行したときにしか表示されません。
2. ウィジェットアプリにその URL を設定します。ページはスクリプトを使わないので、JavaScript の設定はどちらでもかまいません。
3. 色はスマートフォンのライト／ダークに合わせます。固定したいときは URL の末尾に `?theme=dark` か `?theme=light` を付けます。
4. 幅が 520px 以上あると、予定とタスクを左右に並べます。

URL を知っている人は誰でもこのページを見られます（操作はできません）。漏れたときは、設定で「URL を再発行」すると前の URL はすぐ使えなくなり、「削除」すると止まります。日付と時刻は日本時間です。

### KWGT などで自分で描く（JSON）

同じ URL の末尾に `.json` を付けると、同じ内容を JSON で返します（`https://api.mine.hiro15254.com/widget/mine_wg_….json`）。ヘッダーを送れないウィジェット作成アプリ（KWGT など）向けです。

- `text.timer`、`text.events`、`text.tasks` は、そのまま表示できる文字列です。予定とタスクは 1 行に 1 件ずつ改行で区切っています。
- 項目ごとに並べたいときは `timer`、`events[]`、`tasks[]` を使います。中身はページと同じです（予定は終わったものを除き、タスクは最大 8 件で、残りの件数が `moreTasks`）。

KWGT なら、テキストの部品に次のように書くと表示できます（URL は自分のものに置き換えます）。

```
$wg("https://api.mine.hiro15254.com/widget/mine_wg_….json", json, .text.timer)$
$wg("https://api.mine.hiro15254.com/widget/mine_wg_….json", json, .text.events)$
$wg("https://api.mine.hiro15254.com/widget/mine_wg_….json", json, .text.tasks)$
```

KWGT がデータを取り直す間隔は Android の省電力の影響を受け、数十分おきになることがあります。

## Tasker など

ほかのアプリでも、上のヘッダーを付けて同じ URL を呼べば使えます。Tasker なら「HTTP Request」アクションで `GET /timer` を呼び、`text` を通知に出せば、計測中の表示を常に出しておくこともできます。

## Claude から使う

Claude からは MCP で操作できます。設定方法は [claude-mcp.ja.md](claude-mcp.ja.md) を見てください。
