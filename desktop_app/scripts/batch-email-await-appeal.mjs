import pg from 'pg';
// Observe the production scheduler only; never submit or reset an appeal here.
export async function waitForAccountAppeal(id,emit){
 const db=new pg.Client({host:'127.0.0.1',port:45432,user:'autovinted',database:'autovinted'});
 await db.connect();
 try{
  const deadline=Date.now()+360000;
  let previous;
  while(true){
   const job=(await db.query("SELECT state,last_error FROM desktop_auto_appeals WHERE country_code='GB' AND account_id=$1",[id])).rows[0];
   if(!job)return;
   if(job.state!==previous){emit('Observe complete automatic appeal branch',{id,...job});previous=job.state;}
   if(!['pending','running'].includes(job.state))return job;
   if(Date.now()>deadline)throw new Error('Production appeal remains active; do not close its window mid-flow');
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
 }finally{await db.end();}
}
