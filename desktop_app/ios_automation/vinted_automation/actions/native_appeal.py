"""Observed UK native appeal route; never registers, requests mail or retries submit."""
import random
import time
from xml.etree import ElementTree as ET
from ..desktop_account import active_account
from ..localization import _xpath_literal
from ..wda import WDAError
from .native_appeal_support import (acknowledged, capture_scene, normalized,
    tap_inline_appeal, text_digest)

ROUTE='iphone12-ios16.6-legacy-v1'

def nodes(root,kind,name=None,visible=True):
    return [n for n in root.iter(kind) if (not visible or n.get('visible') in {'true','1'})
        and (name is None or name in {n.get('name'),n.get('label')})]

def unique(root,kind,name):
    found=nodes(root,kind,name)
    if len(found)!=1:raise WDAError('Native appeal control is not unique: '+name)
    return found[0]

def official_notice(root,context):
    if not nodes(root,'XCUIElementTypeStaticText','Vinted') or not nodes(root,'XCUIElementTypeButton','conversation_avatar'):
        return None
    found=[n.get('label','') for n in nodes(root,'XCUIElementTypeOther','portal_conversation_bubble_message',False)
        if normalized(n.get('label')).startswith(context['shopName']+',')
        and 'permanently banned your account' in n.get('label','') and 'Vinted Moderation Team' in n.get('label','')]
    return found[0] if len(found)==1 else None

def receipt_matches(root,context,attempt):
    notice=official_notice(root,context)
    if not notice or text_digest(notice)!=attempt['noticeDigest']:return False
    messages=nodes(root,'XCUIElementTypeOther','portal_conversation_bubble_message',False)
    outgoing=[n for n in messages if normalized(n.get('label'))==normalized(attempt['body'])]
    official=[n for n in root.iter('XCUIElementTypeOther') if n.get('name','').startswith('Message from Vinted,')
        and ('Hello '+context['shopName']+',') in n.get('label','')
        and 'Vinted Moderation Team' in n.get('label','') and acknowledged(n.get('label',''))]
    return len(outgoing)==1 and len(official)==1

def keyboard_gesture(root):
    """Observed blank right margin; derive all points from the current native AX tree."""
    keyboard=nodes(root,'XCUIElementTypeKeyboard')
    if not keyboard:return None
    if len(keyboard)!=1:raise WDAError('Appeal keyboard is not unique')
    field=unique(root,'XCUIElementTypeTextView','notice_appeal_form_input_field_text_area')
    photo=unique(root,'XCUIElementTypeButton','upload_photo')
    windows=nodes(root,'XCUIElementTypeWindow')
    if not windows:raise WDAError('Native appeal window is unavailable')
    window=windows[0]
    x=float(window.get('x'))+float(window.get('width'))-7
    y0=float(photo.get('y'))+float(photo.get('height'))+14
    y1=min(float(keyboard[0].get('y'))-33,y0+160)
    if y1-y0<80 or x<=float(field.get('x'))+float(field.get('width')):
        raise WDAError('No verified blank margin for dismissing the appeal keyboard')
    for node in root.iter():
        if node.get('visible') not in {'true','1'} or node.tag not in {'XCUIElementTypeButton','XCUIElementTypeTextView','XCUIElementTypeTextField'}:continue
        nx,ny,nw,nh=[float(node.get(k,0)) for k in ('x','y','width','height')]
        if nx<=x<=nx+nw and max(ny,y0)<min(ny+nh,y1):raise WDAError('Appeal keyboard gesture crosses a control')
    return x,y0,x,y1

class Flow:
    def __init__(self,run,client,context):self.run,self.client,self.context=run,client,context
    def source(self):return ET.fromstring(self.client.source())
    def wait(self,predicate,description,timeout=60):
        until=time.monotonic()+timeout
        while True:
            root=self.source()
            if predicate(root):return root
            errors=[n.get('label','') for n in nodes(root,'XCUIElementTypeStaticText')
                if n.get('label','').casefold() in {'something went wrong','no internet connection','network error'}]
            if errors:raise WDAError('Native appeal page reports: '+errors[0])
            if time.monotonic()>=until:raise WDAError('Native appeal response not confirmed: '+description)
            time.sleep(.5)
    def click(self,name,action,*,evidence=None):
        with self.run.step(action,target='current native official appeal') as step:
            node=unique(self.source(),'XCUIElementTypeButton',name)
            if node.get('enabled') not in {'true','1'}:raise WDAError('Native appeal button disabled: '+name)
            element=self.client.find('xpath',"//XCUIElementTypeButton[@visible='true' and @name="+_xpath_literal(node.get('name'))+"]",timeout=1)
            time.sleep(random.uniform(.8,1.8));self.client.click(element)
            self.run.record_evidence(step,evidence or {'observed_control':name,'explicit_clicks':1})
        return step
    def scene(self,name,root=None):return capture_scene(self.run,self.client,self.context,name,root=root or self.source())

def run(run,client):
    binding=active_account.get()
    if binding is None or getattr(getattr(client,'device_route',None),'id',None)!=ROUTE:
        raise WDAError('Native appeal is not verified for this device model/iOS')
    context=binding.request('appeal-context',{})
    if context.get('country')!='GB' or context.get('udid','').casefold()!=getattr(client,'udid','').casefold():
        raise WDAError('Native appeal binding differs from the selected device/account')
    flow=Flow(run,client,context);attempt=context.get('attempt');restoring=bool(attempt)
    try:
        if context.get('alreadyConfirmed'):return {'appeal_completed':True,'saved_receipt_reused':True}
        root=flow.source()
        if nodes(root,'XCUIElementTypeButton','banned_account_action_inbox'):
            flow.scene('blocked-entry',root)
            flow.click('banned_account_action_inbox','Open the banned account native inbox')
            root=flow.wait(lambda r:any('Vinted,' in n.get('label','') and n.get('label','').endswith('Account banned')
                for n in nodes(r,'XCUIElementTypeButton')),'official ban notification')
        candidates=[n for n in nodes(root,'XCUIElementTypeButton') if 'Vinted,' in n.get('label','')
            and n.get('label','').endswith('Account banned') and n.get('name','').startswith('conversation_summary_')]
        if not official_notice(root,context):
            if len(candidates)!=1:raise WDAError('Official native ban notification is not unique')
            flow.scene('inbox',root);flow.click(candidates[0].get('name'),'Open the selected official native ban notification')
            root=flow.wait(lambda r:official_notice(r,context),'selected official ban notice')
        notice=official_notice(root,context)
        if not notice:raise WDAError('Current shop does not match the official ban notice')
        notice_digest=text_digest(notice);flow.scene('official-ban-notice',root)
        if attempt:
            if attempt.get('decisionKey')!=context['decisionKey'] or attempt.get('noticeDigest')!=notice_digest:
                raise WDAError('Saved attempt belongs to another moderation decision; no submit')
        else:
            footers=nodes(root,'XCUIElementTypeOther','conversation_status_body')
            windows=nodes(root,'XCUIElementTypeWindow')
            if not windows:raise WDAError('Current native appeal window is missing')
            w=float(windows[0].get('width'));h=float(windows[0].get('height'))
            if not footers or float(footers[0].get('y'))+float(footers[0].get('height'))>h:
                with run.step('Reveal the selected native ban notice footer',target='current moderation conversation'):
                    time.sleep(random.uniform(.8,1.8));client.drag(w*.5,h*.84,w*.5,h*.33)
                root=flow.source()
            flow.scene('notice-after-scroll',root);tap_inline_appeal(run,client,context)
            for checkbox,button,scene in [('agreement_generic','action_continue','appeal-entry'),
                    ('appeal_agreement_consent_check_box','appeal_agreement_continue_button','appeal-conditions')]:
                root=flow.wait(lambda r:nodes(r,'XCUIElementTypeButton',checkbox),'appeal acknowledgement')
                flow.scene(scene,root);box=unique(root,'XCUIElementTypeButton',checkbox)
                if box.get('value')!='Box unchecked':raise WDAError('Unexpected appeal acknowledgement state')
                flow.click(checkbox,'Acknowledge the observed official appeal conditions')
                root=flow.wait(lambda r:unique(r,'XCUIElementTypeButton',checkbox).get('value')=='Box checked','checked acknowledgement')
                flow.click(button,'Continue after native appeal acknowledgement readback')
            root=flow.wait(lambda r:nodes(r,'XCUIElementTypeTextView','notice_appeal_form_input_field_text_area'),'native appeal form')
            flow.scene('appeal-form',root)
            body=('I am requesting a manual review of the ban on account '+context['shopName']+'. '
                'Please check the registration and account activity records and explain the reason for this decision. '
                'If it was applied in error, please restore access. Thank you.')
            with run.step('Type and read back the full native appeal body',target='native appeal text area') as step:
                field=unique(root,'XCUIElementTypeTextView','notice_appeal_form_input_field_text_area')
                if field.get('value') not in {None,'','Tell us why you’re appealing this decision. Be as specific as possible.'}:
                    raise WDAError('Appeal field already contains text; no overwrite')
                time.sleep(random.uniform(.8,1.8))
                element=client.find('xpath',"//XCUIElementTypeTextView[@name='notice_appeal_form_input_field_text_area']",timeout=1)
                client.click(element);time.sleep(random.uniform(.5,1.2))
                for char in body:client.send_keys(element,char);time.sleep(random.uniform(.02,.06))
                if client.attribute(element,'value')!=body:raise WDAError('Full appeal body readback differs')
                run.record_evidence(step,{'body_readback_verified':True,'body_digest':text_digest(body)})
            gesture=keyboard_gesture(flow.source())
            if gesture:
                with run.step('Dismiss the appeal keyboard using the observed blank form margin',target='native form margin') as step:
                    time.sleep(random.uniform(.8,1.8));client.drag(*gesture)
                    run.record_evidence(step,{'current_blank_margin_verified':True,'gesture':gesture})
            root=flow.wait(lambda r:not nodes(r,'XCUIElementTypeKeyboard'),'appeal keyboard dismissed')
            field=unique(root,'XCUIElementTypeTextView','notice_appeal_form_input_field_text_area')
            submit=unique(root,'XCUIElementTypeButton','notice_appeal_form_submit_action')
            if field.get('value')!=body or submit.get('enabled')!='true':raise WDAError('Appeal form changed before its checkpoint')
            proof={'decision_key':context['decisionKey'],'notice_digest':notice_digest,'body_digest':text_digest(body),
                'current_account_continuity':True,'body_readback_verified':True,'official_notice_verified':True,'submit_enabled':True}
            flow.scene('appeal-form-filled',root)
            with run.step('Verify iOS appeal form and complete body before single submission',target='selected native appeal') as sid:
                run.record_evidence(sid,proof)
            saved=binding.request('appeal-attempt',{'runId':run.run_id,'stepId':sid,'body':body,'noticeDigest':notice_digest})
            attempt=saved['attempt']
            if saved.get('created') is not True:raise WDAError('Appeal attempt already exists; no new submission permitted')
            flow.click('notice_appeal_form_submit_action','Submit the saved iOS appeal exactly once',
                evidence={**proof,'explicit_submit_clicks':1})
        root=flow.wait(lambda r:receipt_matches(r,context,attempt),'matching official support receipt',timeout=90)
        flow.scene('appeal-receipt',root)
        with run.step('Verify the matching iOS official support receipt',target='same native moderation conversation') as sid:
            run.record_evidence(sid,{'decision_key':context['decisionKey'],'notice_digest':attempt['noticeDigest'],
                'body_digest':attempt['bodyDigest'],'current_account_continuity':True,'outgoing_body_matches':True,
                'official_support_sender':True,'support_acknowledgement':True,'restoring_saved_attempt':restoring})
        saved=binding.request('appeal-complete',{'runId':run.run_id,'stepId':sid})
        if saved.get('saved') is not True or saved.get('shop_status')!='已申诉':raise WDAError('Official appeal result readback failed')
        return {'appeal_completed':True,'email_verification_changed':False,'shop_status':'已申诉'}
    except Exception as error:
        try:flow.scene('appeal-unconfirmed')
        except Exception:pass
        binding.request('appeal-failure',{'runId':run.run_id,'reason':str(error)[:400]})
        raise
