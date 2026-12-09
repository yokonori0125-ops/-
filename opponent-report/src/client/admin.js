// データ管理画面：JSON の投入、チームの書き出し、顔写真・ロゴの登録
const $ = (id) => document.getElementById(id);
const ROLE = { manager: '監督', coach: 'コーチ', staff: 'スタッフ', player: '選手' };

const token = () => sessionStorage.getItem('adminToken') || '';

async function call(path, init = {}) {
  const r = await fetch(path, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${token()}` } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(body.error || `HTTP ${r.status}`);
    err.body = body;
    throw err;
  }
  return body;
}

function status(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

async function loadTeams() {
  const { teams } = await (await fetch('/api/teams')).json();
  const sel = $('team');
  const prev = sel.value;
  sel.replaceChildren(...teams.map((t) => Object.assign(document.createElement('option'), { value: t.id, textContent: t.name_ja })));
  if (prev && teams.some((t) => t.id === prev)) sel.value = prev;
  await loadPeople();
}

async function loadPeople() {
  const team = $('team').value;
  const body = $('people');
  body.replaceChildren();
  if (!team) return;
  const { people } = await (await fetch(`/api/teams/${encodeURIComponent(team)}/people`)).json();
  for (const p of people) {
    const tr = document.createElement('tr');
    const img = document.createElement('img');
    img.alt = '';
    if (p.photo_key) img.src = `/img/${p.photo_key}`;
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    input.setAttribute('aria-label', `${p.name_ja} の写真`);
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const r = await call(`/api/admin/people/${encodeURIComponent(p.id)}/photo`, { method: 'PUT', headers: { 'content-type': f.type }, body: f });
        img.src = r.url;
        status('people-status', `${p.name_ja} の写真を登録しました`);
      } catch (e) {
        status('people-status', `${p.name_ja}：${e.message}`, true);
      }
      input.value = '';
    });
    const cells = [img, ROLE[p.role] + (p.title ? `（${p.title}）` : ''), p.squad_number ?? '', p.name_ja, p.id, input];
    for (const c of cells) {
      const td = document.createElement('td');
      if (c instanceof Node) td.appendChild(c);
      else td.textContent = c;
      if (c === p.id) td.className = 'mono';
      tr.appendChild(td);
    }
    body.appendChild(tr);
  }
  status('people-status', `${people.length} 人`);
}

$('token').value = token();
$('token').addEventListener('change', () => sessionStorage.setItem('adminToken', $('token').value.trim()));
$('btn-check').addEventListener('click', async () => {
  sessionStorage.setItem('adminToken', $('token').value.trim());
  try {
    await call('/api/admin/check');
    status('token-status', 'トークンを確認しました');
  } catch (e) {
    status('token-status', e.message, true);
  }
});

$('btn-import').addEventListener('click', async () => {
  const f = $('import-file').files[0];
  const log = $('import-log');
  log.hidden = false;
  if (!f) { log.textContent = 'JSON ファイルを選んでください'; return; }
  log.textContent = '投入しています…';
  try {
    const r = await call('/api/admin/import', { method: 'POST', headers: { 'content-type': 'application/json' }, body: await f.text() });
    log.textContent = `投入しました（SQL ${r.statements} 文）\n${JSON.stringify(r.counts, null, 2)}${r.warnings.length ? `\n\n注意:\n${r.warnings.join('\n')}` : ''}`;
    await loadTeams();
  } catch (e) {
    const b = e.body || {};
    log.textContent = `${e.message}${b.errors ? `\n\n${b.errors.join('\n')}` : ''}${b.warnings?.length ? `\n\n注意:\n${b.warnings.join('\n')}` : ''}`;
  }
});

$('btn-export').addEventListener('click', async () => {
  const team = $('team').value;
  try {
    const data = await call(`/api/admin/export/${encodeURIComponent(team)}`);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `${team}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  } catch (e) {
    status('people-status', e.message, true);
  }
});

$('logo-file').addEventListener('change', async () => {
  const f = $('logo-file').files[0];
  if (!f) return;
  try {
    await call(`/api/admin/teams/${encodeURIComponent($('team').value)}/logo`, { method: 'PUT', headers: { 'content-type': f.type }, body: f });
    status('people-status', 'ロゴを登録しました');
  } catch (e) {
    status('people-status', e.message, true);
  }
  $('logo-file').value = '';
});

$('team').addEventListener('change', loadPeople);
loadTeams().catch((e) => status('people-status', e.message, true));
