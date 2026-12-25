import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {writeFile,mkdir} from 'node:fs/promises';
import {registrationEligibility} from '../dist-electron/registration-eligibility.js';
const out='D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email';await mkdir(out,{recursive:true});
const browser=await chromium.connectOverCDP('http://127.0.0.1:9337');
try{
 const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('file:'));assert.ok(page);
 const countries=await page.evaluate(async()=>window.desktop.listCountries());
 const inventory=[];
 for(const country of countries){
  const value=await page.evaluate(async country=>window.desktop.listEmailAccounts(country),country.code);
  for(const account of value.emails){
   const status=account.fields.shop_status?.value;
   const evidenceKeys=['registration_submitted_at','registration_attempt','registration_password_attempt','shop_name','shop_password','registration_date'];
   const evidence=Object.fromEntries(evidenceKeys.map(key=>[key,Boolean(String(account.fields[key]?.value??'').trim())]));
   const eligibility=registrationEligibility(account.fields);
   const row={id:Number(account.id),country:country.code,countryName:country.name,import_id:Number(account.import_id),filename:account.filename,email:account.email,enabled:account.enabled,status,confirmed:account.fields.registration_confirmed?.value,eligibility,submissionEvidence:evidence,windowId:account.bitbrowser_window_id,windowSeq:account.bitbrowser_window_seq};
   inventory.push(row);
  }
  console.log('EVIDENCE '+JSON.stringify({action:'Read all account rows through country-scoped desktop account-list API',country:country.code,imports:value.imports.map(i=>({id:i.id,filename:i.filename,email_count:i.email_count})),count:value.emails.length}));
 }
 const imports=[];for(const country of countries){const value=await page.evaluate(async country=>window.desktop.listEmailAccounts(country),country.code);for(const item of value.imports)imports.push({country:country.code,id:Number(item.id),filename:item.filename,email_count:Number(item.email_count)});}
 const candidates=inventory.filter(a=>a.enabled&&a.eligibility==='eligible');
 const result={checkedAt:new Date().toISOString(),countries:countries.map(c=>({code:c.code,name:c.name})),imports,accounts:inventory,candidates:candidates.map(a=>a.id)};
 await writeFile(`${out}/all-account-inventory.json`,JSON.stringify(result,null,2));
 console.log('EVIDENCE '+JSON.stringify({action:'Persist all-country all-batch eligibility result',countries:result.countries,imports,count:inventory.length,candidateCount:candidates.length,candidates:candidates.map(a=>({id:a.id,country:a.country,import_id:a.import_id,filename:a.filename}))}));
}finally{await browser.close();}
process.exit();
