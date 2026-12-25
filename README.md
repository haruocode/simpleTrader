# simpleTrader

あまりにもシンプル過ぎる仮想通貨自動売買プログラムです。

## 事前に必要なもの

- Node.js
- Bitflyer口座のAPIキー(本番稼働する場合)
- お金(本番稼働する場合)

## アルゴリズム

- 現在価格(1本前のローソクの終値)が単純移動平均線(SMA)より上の場合に成行買い。
- 現在価格(1本前のローソクの終値)が単純移動平均線(SMA)より下の場合に成行売り。

## 注意事項

BitFlyerのAPI設定やトレード実行の処理はコメントアウトしています。

## APIキーの設定(本番稼働する場合)

`.env.example` をコピーして `.env` を作り、BitflyerのAPIキーを書きます。

```
cp .env.example .env
```

環境変数 `BITFLYER_API_KEY` と `BITFLYER_API_SECRET` で直接設定することもできます。`.env` はGitの管理対象外です。

## 実行方法
### 開発

```
npm run dev
```

### 本番用ビルド
```
npm run build
```
