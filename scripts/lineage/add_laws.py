# 判例の載っている法令のうち系譜の無いもの（省令・名古屋大学のデータに無い法律・漏れていた政令）に、e-Gov の版だけで系譜を作る（2026-12-21）
#   python -I -X utf8 scripts/lineage/add_laws.py
#   読む: LINEAGE_DATA/out/missing.json（relink_hanrei.cjs missing が作る）
#   書く: out/{法令ID}/lineage.json・report.json（build.py の build_egov_only と同じ）と out/added.json（作れた法令 ID。この後 judge_rewrites.py に渡す）
#   名古屋大学のデータは使わない（Actions でも動く）。e-Gov の一番古い版（多くは 2017 年）より前の判決は、その版の同じ番号の規定から追う
#   （lib/currefs.cjs）。1 回に MAX_NEW 本（既定 800）まで。作れなかった法令は次の回にまた試す
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import sources as S          # noqa: E402
from build import build_egov_only     # noqa: E402

MAX_NEW = int(os.environ.get('MAX_NEW', '800'))


def main():
    p = os.path.join(S.DATA, 'out', 'missing.json')
    ids = json.load(open(p, encoding='utf-8')) if os.path.exists(p) else []
    added, failed = [], []
    for lid in ids[:MAX_NEW]:
        try:
            r = build_egov_only(lid, S.title_of(lid))
        except Exception as e:   # 1 つの法令の失敗で残りを止めない
            r = {'law_id': lid, 'error': f'{type(e).__name__}: {str(e)[:160]}'}
        if r.get('error') or not os.path.exists(os.path.join(S.DATA, 'out', lid, 'lineage.json')):
            failed.append({'law_id': lid, 'why': r.get('error') or '系譜を書けなかった'})
            continue
        added.append(lid)
        print(json.dumps({'law_id': lid, 'title': r.get('title'), 'asof': r.get('asof'), 'acts_applied': r.get('acts_applied')}, ensure_ascii=False), flush=True)
    json.dump(added, open(os.path.join(S.DATA, 'out', 'added.json'), 'w', encoding='utf-8'))
    print(f'系譜の無い法令 {len(ids)}・作った {len(added)}・作れなかった {len(failed)}・次の回へ {max(0, len(ids) - MAX_NEW)}')
    for f in failed:
        print(json.dumps(f, ensure_ascii=False))


if __name__ == '__main__':
    main()
