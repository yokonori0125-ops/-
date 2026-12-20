# 試作: SkillCorner の試合データ・局面・トラッキングから、基本／保持時／非保持時の形を推定する
import json, csv, sys, itertools, statistics as st
mdir, mid, trk = sys.argv[1], sys.argv[2], sys.argv[3]
m = json.load(open(f'{mdir}/{mid}_match.json'))
home, away = m['home_team']['id'], m['away_team']['id']
name = {home: m['home_team']['short_name'], away: m['away_team']['short_name']}
P = {p['id']: p for p in m['players']}
# 先発 = start_time が 00:00:00。GK は除く
starters = {t: [p for p in m['players'] if p['team_id'] == t and p['start_time'] == '00:00:00' and p['player_role']['acronym'] != 'GK'] for t in (home, away)}
side = m['home_team_side']  # 前半・後半のホームの攻撃方向
def sign(team, period):  # そのチームが +x 方向に攻めるなら 1
    s = side[period - 1] if period and period <= len(side) else side[0]
    h = 1 if s == 'left_to_right' else -1
    return h if team == home else -h
IP_OK = {'build_up', 'create', 'finish'}
OOP_OK = {'high_block', 'medium_block', 'low_block'}
ip, oop = {home: [], away: []}, {home: [], away: []}
for r in csv.DictReader(open(f'{mdir}/{mid}_phases_of_play.csv')):
    t = int(r['team_in_possession_id']); o = away if t == home else home
    rng = (int(r['frame_start']), int(r['frame_end']))
    if r['team_in_possession_phase_type'] in IP_OK: ip[t].append(rng)
    if r['team_out_of_possession_phase_type'] in OOP_OK: oop[o].append(rng)
def in_ranges(f, rs): return any(a <= f <= b for a, b in rs)
acc = {(t, ph): {} for t in (home, away) for ph in ('ip', 'oop')}
for line in open(trk):
    fr = json.loads(line)
    f, per = fr['frame'], fr['period']
    if not per or not fr['player_data']: continue
    for t in (home, away):
        for ph, rs in (('ip', ip[t]), ('oop', oop[t])):
            if not in_ranges(f, rs): continue
            pts = [(d['player_id'], d['x'], d['y']) for d in fr['player_data'] if d['player_id'] in P and P[d['player_id']]['team_id'] == t and P[d['player_id']]['player_role']['acronym'] != 'GK']
            if len(pts) < 10: continue  # 10 人そろったフレームだけ（退場などは除外）
            s = sign(t, per)
            cx = st.mean(p[1] for p in pts) * s; cy = st.mean(p[2] for p in pts) * s
            for pid, x, y in pts:
                a = acc[(t, ph)].setdefault(pid, [0, 0.0, 0.0])
                a[0] += 1; a[1] += x * s - cx; a[2] += y * s - cy
TEMPLATES = ['4-4-2', '4-2-3-1', '4-3-3', '4-1-4-1', '4-4-1-1', '4-3-1-2', '4-1-2-3', '3-4-3', '3-5-2', '3-4-2-1', '3-2-5', '3-1-6', '2-3-5', '2-4-4', '5-3-2', '5-4-1', '4-2-4', '3-3-4', '2-5-3', '4-1-5']
def classify(avg):  # avg: [(pid, x, y)] 10 人。後ろから詰めて、各ラインの x のばらつきが最小のテンプレートを選ぶ
    pts = sorted(avg, key=lambda p: p[1])
    best = None
    for tpl in TEMPLATES:
        sizes = list(map(int, tpl.split('-'))); i = 0; cost = 0; lines = []
        for n in sizes:
            ln = pts[i:i + n]; i += n
            mx = st.mean(p[1] for p in ln); cost += sum((p[1] - mx) ** 2 for p in ln)
            lines.append(sorted(ln, key=lambda p: -p[2]))  # 左（+y）から右へ
        cost += 4.0 * len(sizes)  # ラインを細かく分けすぎないための罰則
        if best is None or cost < best[0]: best = (cost, tpl, lines)
    return best
ROLE_ORDER = {'CB':1,'LCB':1,'RCB':1,'LB':1,'RB':1,'LWB':2,'RWB':2,'DM':3,'LDM':3,'RDM':3,'CM':4,'LCM':4,'RCM':4,'LM':4,'RM':4,'AM':5,'LAM':5,'RAM':5,'LW':6,'RW':6,'CF':7,'LCF':7,'RCF':7,'LF':7,'RF':7}
for t in (home, away):
    print(f'\n=== {name[t]}')
    roles = sorted((ROLE_ORDER.get(p['player_role']['acronym'], 4), p['player_role']['acronym'], p['short_name']) for p in starters[t])
    print('基本（SkillCorner の役割）:', ', '.join(f'{r} {n}' for _, r, n in roles))
    for ph, label in (('ip', '保持時'), ('oop', '非保持時')):
        a = acc[(t, ph)]
        sts = {p['id'] for p in starters[t]}
        avg = [(pid, v[1] / v[0], v[2] / v[0]) for pid, v in a.items() if pid in sts and v[0] > 0]
        nfr = max((v[0] for v in a.values()), default=0)
        if len(avg) != 10: print(label, ': 先発 10 人がそろわない', len(avg)); continue
        cost, tpl, lines = classify(avg)
        desc = ' / '.join(' '.join(P[p[0]]['short_name'] for p in ln) for ln in lines)
        print(f'{label}: {tpl}（{nfr} フレーム）  後ろ→前: {desc}')
