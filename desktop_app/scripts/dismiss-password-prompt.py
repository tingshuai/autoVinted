"""Dismiss only the authorized save-password prompt in one verified BitBrowser window."""
import argparse
import json
import sys
from pathlib import Path

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--pid',type=int,required=True)
    parser.add_argument('--window-seq',required=True)
    args=parser.parse_args()
    if args.pid<=0 or not args.window_seq.isdigit():raise ValueError('Invalid bound window')
    from pywinauto import Desktop
    matches=[]
    for window in Desktop(backend='uia').windows(process=args.pid):
        if window.descendants(title=args.window_seq,control_type='Button'):
            matches.append(window)
    if len(matches)!=1:return {'handled':False,'reason':'Bound window not uniquely visible'}
    window=matches[0]
    if not window.descendants(title='Save password?'):
        return {'handled':False,'reason':'No save-password prompt'}
    buttons=window.descendants(title='Never',control_type='Button')
    if len(buttons)!=1:return {'detected':True,'handled':False,'reason':'Never button not unique'}
    directory=Path('D:/CodexData/CodexDownloads/vinted-test-evidence/registration-scenarios')
    target=directory/'password-save-bubble.png'
    capture={'screenshot':str(target),'reused':target.exists()}
    if not target.exists():
        directory.mkdir(parents=True,exist_ok=True)
        window.set_focus()
        window.capture_as_image().save(target)
        (directory/'password-save-bubble.json').write_text(json.dumps({'scenario':'password-save-bubble','screenshot':str(target),'source':'native-full-window','context':{'window_seq':args.window_seq}},ensure_ascii=False),encoding='utf-8')
    buttons[0].click()
    if window.descendants(title='Save password?'):
        return {'detected':True,'handled':False,'reason':'Prompt still visible after Never',**capture}
    return {'detected':True,'handled':True,'button':'Never','window_seq':args.window_seq,**capture}

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:print(json.dumps(main(),ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'handled':False,'reason':f'{type(error).__name__}: {error}'},ensure_ascii=False))
        sys.exit(1)
