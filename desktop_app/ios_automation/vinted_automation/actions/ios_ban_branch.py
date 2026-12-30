"""New iOS-only ban exit when email completion was not proven."""
from xml.etree import ElementTree as ET
import time
from ..desktop_account import active_account
from .account_review import has_visible_ban_notice
from .errors import AccountBannedCompletion

def loading_screen_only(root):
    applications=list(root.iter('XCUIElementTypeApplication'))
    if len(applications)!=1 or applications[0].get('name','').casefold()!='vinted':return False
    app=applications[0]
    status_nodes={node for bar in app.iter('XCUIElementTypeStatusBar') for node in bar.iter()}
    visible=[node for node in app.iter() if node not in status_nodes and node.get('visible') in {'true','1'}]
    controls={'XCUIElementTypeButton','XCUIElementTypeTextField','XCUIElementTypeSecureTextField',
        'XCUIElementTypeTextView','XCUIElementTypeLink','XCUIElementTypeSwitch','XCUIElementTypeCheckBox','XCUIElementTypeCell'}
    if any(node.tag in controls for node in visible):return False
    text={node.get('label') or node.get('name') or '' for node in visible if node.tag=='XCUIElementTypeStaticText'}-{''}
    return not text or text<={'Vinted'}

def save_visible_ban(run,client,action_id):
    binding=active_account.get()
    if action_id not in {'vinted.google_register','vinted.email_verify'} or binding is None or client is None:
        return None
    try:
        if binding.read().get('fields',{}).get('registration_confirmed')!='true':return None
        from .reinstall import _dismiss_pending_vinted_notifications
        _dismiss_pending_vinted_notifications(run,client,action_id=action_id)
        source=client.source()
        if loading_screen_only(ET.fromstring(source)):
            with run.step('Wait for Vinted loading screen before checking the new ban branch',target='original Vinted session') as step:
                while loading_screen_only(ET.fromstring(source)):
                    time.sleep(.5)
                    source=client.source()
                run.record_evidence(step,{'loading_screen_left':True,'registration_or_login_sent':False})
        visible=has_visible_ban_notice(ET.fromstring(source),getattr(client,'device_route',None))
    except Exception:
        return None
    if not visible:return None
    with run.step('Record explicit iOS account ban without confirmed email completion',target='current selected Vinted account') as step:
        run.record_evidence(step,{'account_ban_visible':True,'notice':'Your account is blocked',
            'email_completion_confirmed':False,'new_registration_submitted':False})
    proof={'runId':run.run_id,'stepId':step}
    saved=binding.request('appeal-save-visible-ban',proof)
    return AccountBannedCompletion(saved or {},proof)
