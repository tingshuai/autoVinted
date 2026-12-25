"""Export authorized desktop observations for later route analysis, without inferring success."""
import json
import sys
import shutil
from pathlib import Path
from urllib.parse import urlencode
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT))
from db.client import Recorder
from test_db import ensure_db,get
sys.stdout.reconfigure(encoding='utf-8')
ensure_db()
catalog=json.loads((ROOT/'docs/desktop/batch-email-scenarios.json').read_text(encoding='utf-8'))
ids=set(catalog['scope']['account_ids'])
out=Path('D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email/scenarios.json')
def obj(value):return json.loads(value) if isinstance(value,str) else value or {}
with Recorder('Export selected batch desktop scenario evidence',project='Vinted BitBrowser Desktop',flow_version='desktop-scenarios-v1',app_name='AutoVinted') as run:
    print('RUN '+run.run_id,flush=True)
    with run.step('Collect selected-account ordered production runs and case references'):
        runs={}
        for flow in ['Vinted email registration','Vinted bound account login check','BitBrowser account window startup and binding','Automatic flow window cleanup','申述']:
            offset=0
            while True:
                page=get('/runs?'+urlencode({'flow_name':flow,'limit':500,'offset':offset}))
                for item in page:
                    if int(obj(item.get('metadata_json')).get('account_row',0)) in ids:runs[item['id']]=item
                if len(page)<500:break
                offset+=len(page)
        for case in catalog['cases']:
            for run_id in case.get('evidence_runs',[]):
                if run_id not in runs:runs[run_id]=get('/runs/'+run_id)
        records=[]
        for item in sorted(runs.values(),key=lambda r:r['started_at']):
            records.append({'run':item,'steps':get('/steps?run_id='+item['id'])})
    with run.step('Persist scenario catalog and full ordered evidence, verify readback') as step:
        shots=out.parent.parent/'registration-scenarios'
        shots.mkdir(parents=True,exist_ok=True)
        user_image=Path(r'C:\Users\ADMINI~1\AppData\Local\Temp\codex-clipboard-684f730a-2d65-40bc-b5e2-5888f4589788.png')
        bubble=shots/'password-save-bubble.png'
        if user_image.exists() and not bubble.exists():
            shutil.copyfile(user_image,bubble)
            (shots/'password-save-bubble.json').write_text(json.dumps({'scenario':'password-save-bubble','screenshot':str(bubble),'source':'user-provided-full-window','account_row':98,'note':'用户提供的浏览器完整窗口截图；不是自动化重建画面'},ensure_ascii=False,indent=2),encoding='utf-8')
        by_image={}
        for p in sorted(shots.glob('*.json')):
            shot=json.loads(p.read_text(encoding='utf-8'))
            by_image.setdefault(shot['screenshot'],shot)
        screenshots=list(by_image.values())
        payload={**catalog,'records':records,'screenshots':screenshots,'export_run':run.run_id}
        out.parent.mkdir(parents=True,exist_ok=True)
        out.write_text(json.dumps(payload,ensure_ascii=False,indent=2),encoding='utf-8')
        saved=json.loads(out.read_text(encoding='utf-8'))
        assert len(saved['records'])==len(records)
        run.record_evidence(step,{'path':str(out),'cases':len(catalog['cases']),'runs':len(records),'steps':sum(len(r['steps']) for r in records)})
        gallery=['# 场景截图与证据索引','', '仅展示真实现场和用户提供的现场。模拟测试截图不进入此图库；同类情况复用首次完整截图。','']
        titles={'banned':'账号封禁','cookie-consent':'隐私弹窗','existing-email':'邮箱已注册','homepage-loading':'首页仍在加载','security-overlay':'安全验证层遮挡','ip-refresh-cooldown':'IP 刷新冷却','desktop-file-picker':'桌面分组选择','password-save-bubble':'浏览器保存密码提示','email-code':'邮箱验证页面持续加载，未出现输入框','email-code-entry':'邮箱数字验证码输入页','email-code-request':'重新请求邮箱验证码','email-verified-settings':'邮箱已验证的受保护设置','pending-email-settings':'账号设置仍需验证邮箱','scheduled-review-busy':'后台定时复查占用','navigation-timeout-save-prompt':'导航超时与保存密码提示同现'}
        for shot in screenshots:
            filename=Path(shot['screenshot']).as_posix()
            label=titles.get(shot['scenario'],'未确认提交的注册表单' if shot.get('observed',{}).get('path')=='/member/register/email' else '注册后页面现场')
            gallery.extend(['## '+label,'',f"来源：{shot.get('source','自动化完整网页截图')}。首次记录：{shot.get('capturedAt','用户提供')}。",'',f'![{label}]({filename})',''])
        gallery.extend(['## 历史缺图','', '安全验证层遮挡隐私弹窗的早期现场（账号 99）已消失，当时仅有控件及异常日志，没有截图；不得用模拟截图替代。账号 102 早期遮挡提交的原始视口截图保留在同目录运行 ID 文件中，完整场景截图规则在用户要求后生效。账号117首次申诉中间两页和填写页没有独立截图，后续代码补齐取证；没有重发申诉以补造截图。',''])
        historical=shots/'879c0712-f3d5-480f-b0c2-1d9345aeed77-5.png'
        if historical.exists():gallery.extend([f'[账号 102 原始视口截图（不是完整页面）]({historical.as_posix()})',''])
        (out.parent/'scenario-gallery.md').write_text('\n'.join(gallery),encoding='utf-8')
        print(json.dumps({'path':str(out),'cases':len(catalog['cases']),'runs':len(records)},ensure_ascii=False))
