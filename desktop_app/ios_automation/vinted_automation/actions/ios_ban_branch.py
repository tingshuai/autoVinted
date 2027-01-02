"""New iOS-only ban exit when email completion was not proven."""
from xml.etree import ElementTree as ET
import time
import traceback
from ..desktop_account import active_account
from .account_review import ban_notice_evidence
from ..driver_diagnostics import sanitized_driver_value
from ..diagnostics import emit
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
        if binding.read().get('fields',{}).get('registration_confirmed')!='true':
            emit('ban_observation', observation_status='registration_not_confirmed')
            return None
        if getattr(client,'transport_uncertain',False) or getattr(client,'source_unavailable',False):
            emit('ban_observation', observation_status='driver_observation_unavailable',
                 transport_uncertain=getattr(client,'transport_uncertain',False),
                 source_unavailable=getattr(client,'source_unavailable',False))
            return None
        from .reinstall import _dismiss_pending_vinted_notifications
        _dismiss_pending_vinted_notifications(run,client,action_id=action_id)
        source=client.source()
        if loading_screen_only(ET.fromstring(source)):
            deadline=time.monotonic()+30
            with run.step('Wait for Vinted loading screen before checking the new ban branch',target='original Vinted session') as step:
                while loading_screen_only(ET.fromstring(source)) and time.monotonic()<deadline:
                    time.sleep(.5)
                    source=client.source()
                run.record_evidence(step,{'loading_screen_left':not loading_screen_only(ET.fromstring(source)),
                                         'registration_or_login_sent':False,'wait_budget_seconds':30})
        evidence=ban_notice_evidence(ET.fromstring(source))
        emit('ban_observation', **evidence)
        with run.step('Record final native ban classification',target='original Vinted session') as diagnostic_step:
            run.record_evidence(diagnostic_step,evidence)
        visible=evidence['account_ban_visible']
    except Exception as error:
        evidence={'observation_status':'failed','error_type':type(error).__name__,
                  'driver_diagnostics':sanitized_driver_value(getattr(error,'diagnostics',{}))}
        emit('ban_observation_failed',error_stack=''.join(traceback.format_exception(error)),**evidence)
        try:
            with run.step('Record failure to classify original ban page',target='original Vinted session') as step:
                run.record_evidence(step,evidence)
        except Exception as recording_error:
            emit('recorder_write_failed',error_type=type(recording_error).__name__)
        return None
    if not visible:return None
    with run.step('Record explicit iOS account ban without confirmed email completion',target='current selected Vinted account') as step:
        run.record_evidence(step,{'account_ban_visible':True,'notice':'Your account is blocked',
            'email_completion_confirmed':False,'new_registration_submitted':False})
    proof={'runId':run.run_id,'stepId':step}
    saved=binding.request('appeal-save-visible-ban',proof)
    return AccountBannedCompletion(saved or {},proof)
