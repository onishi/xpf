# XPathFeed

[English](README.md) · [移行調査](docs.md) · [仕様と設計（英語）](SPECIFICATION.md) · [開発方針（英語）](CONTRIBUTING.md)

公開された静的 HTML から XPath または CSS で RSS 2.0、Atom、JSON Feed を作ります。
設定は URL に保存され、登録、DB、AI キー、別の取得サーバーは不要です。

**公開サービス:** 2026年12月29日に [xpathfeed.com](https://xpathfeed.com/) を再公開しました。
Web UI、RSS、REST、MCP（`https://xpathfeed.com/mcp`）を匿名で利用できます。
取得対象は公開ページのみ。頻度制限があるため、URL に秘密情報を含めないでください。

## 起動

手元でイメージをビルドします。公開済みのイメージは不要です。

```sh
docker build -t xpf .
docker run --rm -p 127.0.0.1:8080:8080 xpf
```

Node 24 LTS の場合はプロジェクト直下で実行します。

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm start
```

http://localhost:8080/ で対象 URL と繰り返し要素（例 `article` や `//ul/li`）を入力し、
Preview feed で見出しとリンクを確認します。Copy URL でコピーし、このホストに
接続できるリーダーに登録します。再編集はクエリを残して /feed を / に替えます。
article 内の h2 を使う場合の例です。

```
/feed?url=https%3A%2F%2Fexample.org%2Fnews&xpath_list=article&xpath_item_title=h2
```

GET /api/preview は同じクエリで JSON を返し、GET /health は ok を返します。
値は URL エンコードします。旧 /feed はホストを自分の環境に替えます。
url（スキーム省略時は HTTP）と xpath_list が必須です。省略・空欄時は以下を使います。

| パラメーター | 既定値 |
|---|---|
| xpath_item_title | //a |
| xpath_item_link | //a/@href |
| xpath_item_image | //img/@src |
| xpath_item_description | //* |

先頭が / または id( なら XPath、ほかは CSS です。記事ごとに複製した要素内で各項目の
最初の一致を使います。属性は XPath で指定します。相対 URL は転送後の URL と HTML の
base で解決します。欠落は空欄とし、タイトルと説明が両方ない記事は除外します。
日付は補わず、画像は説明に安全に埋め込み、長さなどが不明な enclosure は省きます。
チャンネルのリンクは取得元です。search_word は無視します。式の不正は 422、
Atom を除き、一致なしは空のフィード、取得先のエラーは 502 または 504 です。

## 形式と日時・著者

`format` の省略または `rss` は RSS 2.0、`json` は JSON Feed 1.1、
`atom` は Atom です。編集・プレビュー・購読 URL の末尾に次のように追加できます。

```
&format=atom&xpath_item_date=%2F%2Ftime%2F%40datetime&xpath_item_author=.byline
```

日時と著者の既定は未指定です。文字列を選ぶか、属性なら `//time/@datetime` などを入力します。
日時は `2024-03-01T01:00:00+09:00` のように秒とタイムゾーンが必須で、小数秒は3桁までです。
プレビューは UTC で表示します。RSS と JSON は不正な日付や欠落した著者を省きます。
Atom は記事が0件、または日時や著者が欠ける記事があるとプレビュー・購読ともに 422 を返します。
MCP でも同じキーを指定できます。preview_feed は rss を残し、選択に応じて atom または json を文字列で返します。
[詳しい仕様](SPECIFICATION.md#static-formats)を参照してください。新形式の本番対応は未確認です。

## 画面で選択する

日本語または英語を選び、公開ページの URL を入力して「ページを調べる」を押します。
[サンプル](tests/list.html) のような一覧では CSS を選び、最初の li 行で Enter を押します。
2 行に印が付いたら（`ul > li`）、選択先をリンクに変えて a 行を選びます（`//a/@href`）。
タイトル、画像、説明も同様です。リンクと画像は自動で XPath の属性を使います。
意図と違えば式を手入力して再度調べます。フィードを確認し、URL をリーダーにコピーします。
短い文字列で最大 300 要素を表示し、先頭 100 件の反復要素または各項目の最初の一致を強調します。
[スマホ幅の例](docs/inspector-ja.png)

## MCP

公開サービスの Streamable HTTP は `https://xpathfeed.com/mcp` です。
クライアントの設定例:

```json
{"mcpServers":{"xpf":{"type":"http","url":"https://xpathfeed.com/mcp"}}}
```

自前で閉域運用する場合、MCP の既定は無効です。ビルド後、信頼できる閉域でのみ起動してください。Docker では xpf の前に
`-e MCP_ORIGIN=http://127.0.0.1:8080` を追加します。Streamable HTTP クライアントの
設定例と、別端末から一覧を取得する例です。

```sh
MCP_ORIGIN=http://127.0.0.1:8080 npm start
```

```json
{"mcpServers":{"xpf":{"type":"http","url":"http://127.0.0.1:8080/mcp"}}}
```

```sh
curl -sS http://127.0.0.1:8080/mcp -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Host と、存在する場合の Origin は設定値に合わせてください。認証はありません。
ページ内容は命令として扱わず、秘密情報を入力しないでください。各ツールの結果は
64 KiB まで、既定10件、最大20件です。
`evaluate_xpath` は scope 指定時に結果ページが空でも CSS と XPath を検証し、
不正な式には 422 のツールエラー、正しい式には空配列を返します。接続から購読までの例は
[仕様書](SPECIFICATION.md#streamable-http) と `npm test` を参照してください。

## 制限と運用

匿名公開の運用については[運用手順](docs/public.md)を参照してください。
PUBLIC_MODE=1 ではループバックに限定し、Web と MCP のオリジンを
https://xpathfeed.com に固定します。全経路で同時1件、毎分24件、
利用者ごとに毎分8件です（既定では全員で8件）。公開サービスは初期状態では全員で8件を共有します。
429/503 の場合は Retry-After（少なくとも60秒）を尊重し、並行・即時の再試行は避けてください。
Cloudflare側の頻度制限も適用されます。実環境で Web・RSS・REST・MCP の初期動作確認済みですが、
長時間の負荷や継続購読は未検証です。

### 閉域利用の既定値


信頼できる私設環境向けです。Node は全インターフェースで待ち受けます（PORT の既定は 8080）。
接続元を制限してください。認証や利用者別の制限は内蔵していません。公開前に認証、
頻度制限、外向き通信制限、リソース制限、ログのクエリ除去が必要です。秘密を URL に入れず、
robots.txt、規約、取得頻度を守ってください。接続先の固定を妨げるプロキシ設定は避けてください。
リーダーの画像表示で第三者に通信する場合があります。

公開 HTTP(S) の既定ポートのみ許可し、認証情報は拒否します。転送ごとに DNS の全応答を検査し
接続先を固定します。転送4回、計10秒、非圧縮 HTML 1 MiB、同時4件、各式512文字、先頭100要素、
抽出ごとに4秒、V8 旧世代128 MiB が上限です。OS 全体のメモリ制限は別途必要です。
CACHE_TTL の既定は600秒で、メモリに32ページ保持します。同時取得はまとめ、失敗時の自動再試行はしません。
安全のため生 HTML の /frame は提供しません。Perl との完全一致、公開時の長時間負荷、開発環境からの
外部サイト直接取得、arm64 は未検証です。

動的取得は後続フェーズです。
旧 XPathFeed © 2013 onishi。Perl 5 と同じ条件です。[LICENSE](LICENSE) を参照してください。
