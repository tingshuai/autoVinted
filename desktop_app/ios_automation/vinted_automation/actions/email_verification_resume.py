"""Continue only an already confirmed account's current iOS email session."""
from ..desktop_account import active_account
from ..desktop_store import DesktopReviewRequired
from .errors import HumanRequired
from .mailbox_verification import (_code_page_state, verify_with_mailbox_code,
                                    phone_registration_gate_visible, confirm_phone_gate_after_code)


def run(run, client):
    binding = active_account.get()
    if binding is None or not getattr(binding, 'shared_mailbox', False):
        raise DesktopReviewRequired('邮箱验证恢复必须绑定已选中的线上 iOS 账号')
    with run.step('Confirm accepted registration before continuing the original iOS email session') as step:
        row = binding.read()
        fields = row.get('fields', {})
        email = row.get('email', '').strip()
        username = fields.get('shop_name', '').strip()
        if (fields.get('registration_confirmed') != 'true' or not username or not email
                or not fields.get('registration_submitted_at')):
            raise DesktopReviewRequired('没有已确认的注册及账号归属证据，不能恢复邮箱验证')
        run.record_evidence(step, {'registration_confirmed': True,
                                   'registration_submit_attempted': False,
                                   'automatic_login_attempted': False})
    source = client.source()
    if not phone_registration_gate_visible(source):
        still_email, _busy = _code_page_state(client)
        if not still_email:
            raise HumanRequired('The original account is not on its email or phone verification page',
                                page='Vinted email verification recovery', options=['review_the_live_page'])
        verify_with_mailbox_code(run, client, account_email=email, supplied_code=None,
                                 action_id='vinted.email_verify')
        from .google_signup import _wait_for_post_email_phone_gate
        source = _wait_for_post_email_phone_gate(run, client, action_id='vinted.email_verify')
    # An existing phone page is observed without sending another code. The
    # desktop must independently validate this account's persisted fresh mail,
    # verified full entry and single submission before accepting this proof.
    saved = confirm_phone_gate_after_code(run, source, binding, binding.slot, username,
                                          action_id='vinted.email_verify')
    return {'email_verified': True, 'email_verified_phone_pending': True,
            'phone_number_entered': False, 'registration_submit_attempted': False,
            'automatic_login_attempted': False, 'shop_status': saved.get('shop_status')}
