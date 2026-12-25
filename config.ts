import 'dotenv/config'

// APIキーは環境変数か.envファイルで設定する(.env.exampleを参照)
export default {
  apiKey: process.env.BITFLYER_API_KEY || '',
  secret: process.env.BITFLYER_API_SECRET || ''
}
