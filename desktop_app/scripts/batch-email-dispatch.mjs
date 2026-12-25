import {scenarioScreenshot} from '../dist-electron/registration-evidence.js';

// Only this explicit rejection is safe to retry: main rejects before dispatch.
// All other errors, including ambiguous IPC failures, propagate unchanged.
export async function afterScheduledReview(page, action, emit) {
 const deadline=Date.now()+180000;
 let recorded=false;
 while(true) {
  try { return await action(); }
  catch(error) {
   if(!String(error).includes('正在进行注册后定时复查，请稍后重试')||Date.now()>=deadline)throw error;
   if(!recorded) {
    recorded=true;
    const protectedUrlVisible=page?.url().startsWith('file:')&&await page.evaluate(()=>/license=|[?&]sign=/i.test(document.body.innerText)||[...document.querySelectorAll('input,textarea')].some(e=>/license=|[?&]sign=/i.test(e.value)));
    const capture=protectedUrlVisible?{screenshotUnavailable:true,reason:'Protected refresh authorization is visible; do not persist it'}:await scenarioScreenshot(page,{reason:'scheduled review busy; request not dispatched'},'scheduled-review-busy');
    emit('Wait for scheduled review after explicit pre-dispatch rejection',capture);
   }
   await new Promise(resolve=>setTimeout(resolve,2000));
  }
 }
}
