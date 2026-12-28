# XPathFeed

[English](README.md) · [移行調査](docs.md) · [仕様と設計（英語）](SPECIFICATION.md) · [開発方針（英語）](CONTRIBUTING.md)

公開された静的 HTML から XPath または CSS で RSS 2.0 を作ります。
設定は URL に保存され、登録、DB、AI キー、別の取得サーバーは不要です。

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
一致なしは空のフィード、取得先のエラーは 502 または 504 です。

## 制限と運用

信頼できる私設環境向けです。Node は全インターフェースで待ち受けます（PORT の既定は 8080）。
接続元を制限してください。認証や利用者別の制限は内蔵していません。公開前に認証、
頻度制限、外向き通信制限、リソース制限、ログのクエリ除去が必要です。秘密を URL に入れず、
robots.txt、規約、取得頻度を守ってください。接続先の固定を妨げるプロキシ設定は避けてください。
リーダーの画像表示で第三者に通信する場合があります。

公開 HTTP(S) の既定ポートのみ許可し、認証情報は拒否します。転送ごとに DNS の全応答を検査し
接続先を固定します。転送4回、計10秒、非圧縮 HTML 1 MiB、同時4件、各式512文字、先頭100要素、
抽出ごとに4秒、V8 旧世代128 MiB が上限です。OS 全体のメモリ制限は別途必要です。
CACHE_TTL の既定は600秒で、メモリに32ページ保持します。同時取得はまとめ、失敗時の自動再試行はしません。
安全のため生 HTML の /frame は提供しません。Perl との完全一致、公開運用、開発環境からの
外部サイト直接取得、arm64 は未検証です。

MCP、視覚的な選択と多言語化、動的取得と別形式は後続フェーズです。
旧 XPathFeed © 2013 onishi。Perl 5 と同じ条件です。[LICENSE](LICENSE) を参照してください。
