// 2 つの画面で共通：Firebase の初期化、ログイン画面、権限の確認。
import { initFirebase, onUser, signIn, signOut, accessOf } from './store.js';

const $ = (id) => document.getElementById(id);

/**
 * ログインして権限が確認できたら onReady({ user, role }) を呼ぶ。
 * @param {{ requireAdmin?: boolean, onReady: Function }} opts
 */
export async function startSession({ requireAdmin = false, onReady }) {
  // 他のサイトの中（iframe）に埋め込まれたら動かない（GitHub Pages では埋め込み禁止のヘッダーを付けられないため）
  if (window.top !== window.self) {
    document.body.textContent = 'このページは他のサイトに埋め込んで使うことはできません。';
    return;
  }
  const gate = $('gate');
  const main = $('main');
  const msg = $('gate-msg');
  const showGate = (text, { signedIn = false } = {}) => {
    main.hidden = true;
    gate.hidden = false;
    msg.textContent = text;
    $('btn-signin').hidden = signedIn;
    $('btn-signout-gate').hidden = !signedIn;
  };
  try {
    await initFirebase();
  } catch (e) {
    showGate(`設定を読み込めません：${e.message}`);
    $('btn-signin').hidden = true;
    return;
  }
  $('btn-signin').addEventListener('click', async () => {
    try {
      await signIn();
    } catch (e) {
      if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') {
        msg.textContent = `ログインできませんでした：${e.code || e.message}`;
      }
    }
  });
  for (const id of ['btn-signout', 'btn-signout-gate']) $(id).addEventListener('click', () => signOut());

  let started = false;
  onUser(async (user) => {
    $('user-email').textContent = user ? user.email : '';
    $('btn-signout').hidden = !user;
    if (!user) {
      if (started) location.reload(); // ログアウトしたら画面の内容を消す
      showGate('社内の登録メンバーだけが使えます。Google アカウントでログインしてください。');
      return;
    }
    let role;
    try {
      role = await accessOf(user);
    } catch (e) {
      showGate(`権限を確認できません：${e.message}`, { signedIn: true });
      return;
    }
    if (!role) {
      showGate(`${user.email} は登録されていません。管理者にこのメールアドレスを伝えて、メンバーに追加してもらってください。`, { signedIn: true });
      return;
    }
    if (requireAdmin && role !== 'admin') {
      showGate('このページは管理者だけが使えます。', { signedIn: true });
      return;
    }
    gate.hidden = true;
    main.hidden = false;
    if (!started) {
      started = true;
      await onReady({ user, role });
    }
  });
}
