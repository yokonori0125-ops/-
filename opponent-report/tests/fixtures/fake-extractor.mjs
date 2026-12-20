// テスト用の取り出し役（Claude の代わり）。模擬クラブサイト（tests/ingest.test.mjs）の決まった書式を読む。
//   選手: 「P#<背番号>|<英字名>|<日本語名>|<GK/DF/MF/FW>」の直後の [IMG ... src="..."]
//   監督: 「M|<英字名>|<日本語名>」
export class FakeExtractor {
  usage = { input_tokens: 0, output_tokens: 0 };

  async pickPages(home) {
    this.usage.input_tokens += home.text.length;
    const pages = home.links
      .filter((l) => /選手|スタッフ/.test(l.text))
      .map((l) => ({ url: l.url, kind: l.text.includes('選手') ? 'squad' : 'staff' }));
    // 公式サイトの外のリンクも混ぜる（呼び出し側で捨てられること）
    pages.push({ url: 'https://outside.example/squad', kind: 'squad' });
    return { pages, note: 'fake' };
  }

  async extractTeam(pages) {
    const people = [];
    let crest = null;
    for (const p of pages) {
      this.usage.input_tokens += p.text.length;
      crest ??= p.text.match(/\[IMG alt="crest" src="([^"]+)"\]/)?.[1] ?? null;
      for (const m of p.text.matchAll(/P#(\d+)\|([^|]+)\|([^|]+)\|(GK|DF|MF|FW)[\s\S]*?\[IMG alt="[^"]*" src="([^"]+)"\]/g)) {
        people.push({ role: 'player', title: null, name_en: m[2], name_local: null, name_ja: m[3], squad_number: Number(m[1]), position: m[4], detail_position: null, birth_date: '2001-02-03', nationality: 'Japan', photo_url: m[5], source_url: p.url });
      }
      for (const m of p.text.matchAll(/M\|([^|]+)\|([^|\n]+)/g)) {
        people.push({ role: 'manager', title: '監督', name_en: m[1], name_local: null, name_ja: m[2].trim(), squad_number: null, position: null, detail_position: null, birth_date: '1975-06-07', nationality: 'Brazil', photo_url: null, source_url: p.url });
      }
    }
    this.usage.output_tokens += people.length;
    return {
      team: { name_ja: '自動の名前', name_en: 'Fake Club FC', short_name: 'フェイク', country: 'Japan', league_name: 'Fake League', primary_color: '#123456', crest_url: crest },
      people,
      missing: [],
    };
  }
}
