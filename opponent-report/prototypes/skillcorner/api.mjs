// SkillCorner API の最小クライアント（本番の src/skillcorner/api.mjs を使う）
// 認証：環境変数 SKILLCORNER_USERNAME・SKILLCORNER_PASSWORD があれば Basic 認証を付ける（手元のコンピューター向け）。
// なければ何も付けず、クラウド環境の Network secret（プロキシが Basic 認証を付ける）に任せる
import { createClient } from '../../src/skillcorner/api.mjs';

export const { get, getAll } = createClient();
