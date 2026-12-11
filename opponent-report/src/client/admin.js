// データ管理画面：メンバー、JSON の投入・書き出し、顔写真・ロゴ（管理者のみ）
import { startSession } from './session.js';
import {
  listTeams, listRoster, importBundle, exportTeam, uploadImage, photoDataUrl,
  listMembers, addMember, removeMember,
} from './store.js';

const $ = (id) => document.getElementById(id);
const ROLE = { manager: '監督', coach: 'コーチ', staff: 'スタッフ', player: '選手' };
const MEMBER_ROLE = { admin: '管理者', viewer: '閲覧' };
let me;

function status(id, text, error = false) {
  $(id).textContent = text;
  $(id).classList.toggle('error', error);
}

function cell(content, className) {
  const td = document.createElement('td');
  if (content instanceof Node) td.appendChild(content);
  else td.textContent = content ?? '';
  if (className) td.className = className;
  return td;
}

async function loadMembers() {
  const list = await listMembers();
  const body = $('members');
  body.replaceChildren();
  for (const m of list) {
    const tr = document.createElement('tr');
    const btn = Object.assign(document.createElement('button'), { type: 'button', textContent: '削除' });
    btn.disabled = m.email === me;
    btn.addEventListener('click', async () => {
      if (!confirm(`${m.email} を削除しますか？（ログインしても使えなくなります）`)) return;
      try {
        await removeMember(m.email);
        await loadMembers();
        status('member-status', `${m.email} を削除しました`);
      } catch (e) {
        status('member-status', e.message, true);
      }
    });
    tr.append(cell(m.email, 'mono'), cell(MEMBER_ROLE[m.role] || m.role), cell(m.addedBy, 'mono'), cell(btn));
    body.appendChild(tr);
  }
}

async function loadTeams() {
  const teams = await listTeams();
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
  if (!team) { status('people-status', 'チームがありません。JSON を投入してください'); return; }
  const roster = await listRoster(team);
  for (const r of roster) {
    const p = r.person;
    const tr = document.createElement('tr');
    const img = document.createElement('img');
    img.alt = '';
    if (p.photo_key) photoDataUrl(p.photo_key).then((u) => { if (u) img.src = u; });
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    input.setAttribute('aria-label', `${p.name_ja} の写真`);
    input.addEventListener('change', async () => {
      const f = input.files[0];
      if (!f) return;
      try {
        const res = await uploadImage('person', p.id, f);
        img.src = res.dataUrl;
        status('people-status', `${p.name_ja} の写真を登録しました`);
      } catch (e) {
        status('people-status', `${p.name_ja}：${e.message}`, true);
      }
      input.value = '';
    });
    tr.append(cell(img), cell(ROLE[r.role] + (r.title ? `（${r.title}）` : '')), cell(r.squad_number ?? ''), cell(p.name_ja), cell(p.id, 'mono'), cell(input));
    body.appendChild(tr);
  }
  status('people-status', `${roster.length} 人`);
}

async function init({ user }) {
  me = user.email.toLowerCase();
  $('btn-add-member').addEventListener('click', async () => {
    try {
      await addMember($('member-email').value, $('member-role').value, me);
      status('member-status', `${$('member-email').value.trim()} を追加しました。この Google アカウントでログインすると使えます`);
      $('member-email').value = '';
      await loadMembers();
    } catch (e) {
      status('member-status', e.code === 'permission-denied' ? '追加できません（権限がないか、メールアドレスの形式が不正です）' : e.message, true);
    }
  });

  $('btn-import').addEventListener('click', async () => {
    const f = $('import-file').files[0];
    const log = $('import-log');
    log.hidden = false;
    if (!f) { log.textContent = 'JSON ファイルを選んでください'; return; }
    let bundle;
    try {
      bundle = JSON.parse(await f.text());
    } catch {
      log.textContent = 'JSON として読めません';
      return;
    }
    log.textContent = '投入しています…';
    try {
      const r = await importBundle(bundle, (done, total) => { log.textContent = `投入しています… ${done} / ${total}`; });
      if (!r.ok) {
        log.textContent = `入力に誤りがあります。何も書き込んでいません\n\n${r.errors.join('\n')}${r.warnings.length ? `\n\n注意:\n${r.warnings.join('\n')}` : ''}`;
        return;
      }
      log.textContent = `投入しました（${r.writes} 件）\n${JSON.stringify(r.counts, null, 2)}${r.warnings.length ? `\n\n注意:\n${r.warnings.join('\n')}` : ''}`;
      await loadTeams();
    } catch (e) {
      log.textContent = `書き込みに失敗しました：${e.message}（途中まで書き込まれている可能性があります。同じファイルをもう一度投入すると揃います）`;
    }
  });

  $('btn-export').addEventListener('click', async () => {
    const team = $('team').value;
    if (!team) return;
    try {
      const data = await exportTeam(team);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `${team}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      status('people-status', e.message, true);
    }
  });

  $('logo-file').addEventListener('change', async () => {
    const f = $('logo-file').files[0];
    if (!f || !$('team').value) return;
    try {
      await uploadImage('logo', $('team').value, f);
      status('people-status', 'ロゴを登録しました');
    } catch (e) {
      status('people-status', e.message, true);
    }
    $('logo-file').value = '';
  });

  $('team').addEventListener('change', loadPeople);
  await Promise.all([
    loadMembers().catch((e) => status('member-status', e.message, true)),
    loadTeams().catch((e) => status('people-status', e.message, true)),
  ]);
}

startSession({ requireAdmin: true, onReady: init });
